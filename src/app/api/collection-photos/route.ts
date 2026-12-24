import { createHash, randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { getAuth, hasAccess, InactiveAccountError, recheckActiveAccounts } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { collectionItems, collectionPhotos } from "@/lib/db/schema";
import { collectionItemAccess } from "@/lib/data/collections";
import { COLLECTION_LIMITS } from "@/lib/finance/collections";
import { isSameOrigin } from "@/lib/http/same-origin";
import { loggableError } from "@/lib/log-error";
import { cleanFileName, isUuid, MAX_RECEIPT_BYTES, sniffReceiptType, stripJpegMetadata } from "@/lib/receipts/format";
import { receiptsUnavailable, removeReceiptFile, writeReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Add a photo (`file`) to a collection item (`itemId`): editor access on its collection. Photos only (the browser
 * re-encodes them to JPEG); EXIF and GPS are stripped again here. Stored beside receipts, outside the backup file.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail(403, "Bad origin");
  const auth = await getAuth();
  if (!auth) return fail(401, "Not signed in");

  const length = Number(req.headers.get("content-length"));
  if (!length) return fail(411, "Choose a photo.");
  if (length > MAX_RECEIPT_BYTES + 64 * 1024) return fail(413, "That photo is over 10 MB.");

  const form = await req.formData().catch(() => null);
  const itemId = form?.get("itemId");
  const file = form?.get("file");
  if (typeof itemId !== "string" || !isUuid(itemId)) return fail(404, "Unknown item.");
  if (!(file instanceof File) || !file.size) return fail(400, "Choose a photo.");

  const access = await collectionItemAccess(auth, itemId);
  if (!access) return fail(404, "Unknown item.");
  if (!hasAccess(access.accessLevel, "editor") || access.archived) return fail(403, "You can view this collection but not add to it.");
  const unavailable = await receiptsUnavailable();
  if (unavailable) return fail(503, unavailable);

  const raw = new Uint8Array(await file.arrayBuffer());
  if (raw.length > MAX_RECEIPT_BYTES) return fail(413, "That photo is over 10 MB.");
  if (sniffReceiptType(raw) !== "image/jpeg") return fail(415, "Only photos can be added.");
  const bytes = stripJpegMetadata(raw);
  if (!bytes) return fail(415, "That photo couldn't be read.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const mine = and(eq(collectionPhotos.itemId, itemId), eq(collectionPhotos.householdId, auth.user.householdId));
  const [{ n }] = await db.select({ n: count() }).from(collectionPhotos).where(mine);
  if (n >= COLLECTION_LIMITS.photos) return fail(409, `An item can have ${COLLECTION_LIMITS.photos} photos at most.`);
  const [same] = await db.select({ id: collectionPhotos.id }).from(collectionPhotos).where(and(mine, eq(collectionPhotos.sha256, sha256)));
  if (same) return fail(409, "That photo is already on this item.");

  const id = randomUUID();
  const fileName = cleanFileName(file.name, "image/jpeg");
  try {
    await writeReceiptFile(auth.user.householdId, id, bytes);
  } catch (err) {
    console.error("[collection-photos] write failed", { id, ...loggableError(err) });
    return fail(500, "The photo couldn't be saved. The server log has the details.");
  }
  // The cap is counted again under the item's lock, so uploads at the same moment can't pass it together.
  let committing = false;
  const result = await db
    .transaction(async (tx) => {
      // Archived or merged away since the check above: refused (the account before the item, the order writes use).
      try {
        await recheckActiveAccounts(tx, [access.item.accountId]);
      } catch (err) {
        if (err instanceof InactiveAccountError) return { status: 403, error: "That collection is archived. Restore it on Accounts first." };
        throw err;
      }
      const [parent] = await tx
        .select({ id: collectionItems.id, accountId: collectionItems.accountId })
        .from(collectionItems)
        .where(and(eq(collectionItems.id, itemId), eq(collectionItems.householdId, auth.user.householdId)))
        .for("update");
      if (!parent || parent.accountId !== access.item.accountId) return { status: 404, error: "Unknown item." };
      const [{ n: now }] = await tx.select({ n: count() }).from(collectionPhotos).where(mine);
      if (now >= COLLECTION_LIMITS.photos) return { status: 409, error: `An item can have ${COLLECTION_LIMITS.photos} photos at most.` };
      const [row] = await tx
        .insert(collectionPhotos)
        .values({ id, householdId: auth.user.householdId, itemId, uploadedByUserId: auth.user.id, fileName, contentType: "image/jpeg", sizeBytes: bytes.length, sha256 })
        .onConflictDoNothing()
        .returning({ id: collectionPhotos.id, fileName: collectionPhotos.fileName });
      committing = true;
      return row ? { row } : { status: 409, error: "That photo is already on this item." };
    })
    .catch(async (err: unknown) => {
      // Thrown inside, before the commit: rolled back, so the file goes. A failed commit may still have saved the
      // row: the file stays, and the hourly sweep removes it if no row names it.
      if (!committing) await removeReceiptFile(auth.user.householdId, id).catch(() => undefined);
      throw err;
    });
  if (!("row" in result) || !result.row) {
    await removeReceiptFile(auth.user.householdId, id);
    return fail(result.status, result.error);
  }
  return Response.json({ photo: result.row });
}
