import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getAuth, hasAccess, InactiveAccountError, recheckActiveAccounts } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { collectionCosts, collectionReceipts } from "@/lib/db/schema";
import { collectionItemAccess } from "@/lib/data/collections";
import { isSameOrigin } from "@/lib/http/same-origin";
import { loggableError } from "@/lib/log-error";
import { removeUnusedCollectionReceipts } from "@/lib/receipts/collection-receipts";
import { cleanFileName, isUuid, MAX_RECEIPT_BYTES, sniffReceiptType, stripJpegMetadata } from "@/lib/receipts/format";
import { receiptsUnavailable, removeReceiptFile, writeReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => Response.json({ error }, { status });

type Kept = Pick<typeof collectionReceipts.$inferSelect, "id" | "fileName" | "contentType">;
type Outcome = { status: number; error: string } | { receipt: Kept; replaced: string | null };

/**
 * Put a receipt (`file`, a photo the browser re-encoded to JPEG, or a PDF) on a collection cost line (`costId`):
 * editor access on its collection. The same file already in that collection is reused, so one invoice can back
 * several lines. Stored beside the transaction receipts, outside the backup file.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail(403, "Bad origin");
  const auth = await getAuth();
  if (!auth) return fail(401, "Not signed in");

  const length = Number(req.headers.get("content-length"));
  if (!length) return fail(411, "Choose a receipt.");
  if (length > MAX_RECEIPT_BYTES + 64 * 1024) return fail(413, "That receipt is over 10 MB.");

  const form = await req.formData().catch(() => null);
  const costId = form?.get("costId");
  const file = form?.get("file");
  if (typeof costId !== "string" || !isUuid(costId)) return fail(404, "Unknown cost.");
  if (!(file instanceof File) || !file.size) return fail(400, "Choose a receipt.");

  const [cost] = await db
    .select()
    .from(collectionCosts)
    .where(and(eq(collectionCosts.id, costId), eq(collectionCosts.householdId, auth.user.householdId)));
  const access = cost ? await collectionItemAccess(auth, cost.itemId) : null;
  if (!cost || !access) return fail(404, "Unknown cost.");
  if (!hasAccess(access.accessLevel, "editor") || access.archived) return fail(403, "You can view this collection but not change it.");
  const unavailable = await receiptsUnavailable();
  if (unavailable) return fail(503, unavailable);

  const raw = new Uint8Array(await file.arrayBuffer());
  if (raw.length > MAX_RECEIPT_BYTES) return fail(413, "That receipt is over 10 MB.");
  const type = sniffReceiptType(raw);
  if (!type) return fail(415, "Only photos and PDFs can be added.");
  const bytes = type === "image/jpeg" ? stripJpegMetadata(raw) : raw;
  if (!bytes) return fail(415, "That photo couldn't be read.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const accountId = access.item.accountId;

  const householdId = auth.user.householdId;
  const newId = randomUUID();
  const columns = { id: collectionReceipts.id, fileName: collectionReceipts.fileName, contentType: collectionReceipts.contentType };
  const sameFile = and(eq(collectionReceipts.accountId, accountId), eq(collectionReceipts.sha256, sha256));
  let wroteFile = false;
  let committing = false;
  // One transaction: the collection still active, the line locked, and the same file already in this collection
  // share-locked while the line takes it, so removing unused receipts at the same moment can't take it away.
  const out = await db
    .transaction(async (tx): Promise<Outcome> => {
      try {
        await recheckActiveAccounts(tx, [accountId]);
      } catch (err) {
        if (err instanceof InactiveAccountError) return { status: 403, error: "That collection is archived. Restore it on Accounts first." };
        throw err;
      }
      const [line] = await tx
        .select({ receiptId: collectionCosts.receiptId })
        .from(collectionCosts)
        .where(and(eq(collectionCosts.id, cost.id), eq(collectionCosts.householdId, householdId)))
        .for("update");
      if (!line) return { status: 404, error: "Unknown cost." };
      let [receipt] = await tx.select(columns).from(collectionReceipts).where(sameFile).for("share");
      if (!receipt) {
        try {
          await writeReceiptFile(householdId, newId, bytes);
        } catch (err) {
          console.error("[collection-receipts] write failed", { id: newId, ...loggableError(err) });
          return { status: 500, error: "The receipt couldn't be saved. The server log has the details." };
        }
        wroteFile = true;
        const inserted = await tx
          .insert(collectionReceipts)
          .values({ id: newId, householdId, accountId, uploadedByUserId: auth.user.id, fileName: cleanFileName(file.name, type), contentType: type, sizeBytes: bytes.length, sha256 })
          .onConflictDoNothing()
          .returning(columns);
        // The same file arrived at the same moment and was saved first: use that one.
        receipt = inserted[0] ?? (await tx.select(columns).from(collectionReceipts).where(sameFile).for("share"))[0];
      }
      if (!receipt) return { status: 409, error: "Try that again." };
      await tx.update(collectionCosts).set({ receiptId: receipt.id, updatedAt: new Date() }).where(eq(collectionCosts.id, cost.id));
      committing = true;
      return { receipt, replaced: line.receiptId && line.receiptId !== receipt.id ? line.receiptId : null };
    })
    .catch(async (err: unknown) => {
      // Thrown before the commit: rolled back, so a file written for it goes. A failed commit may still have saved
      // the row: the file stays, and the hourly sweep removes it if no row names it.
      if (wroteFile && !committing) await removeReceiptFile(householdId, newId).catch(() => undefined);
      throw err;
    });
  // Written but not the one kept (refused, or an identical file was saved first).
  if (wroteFile && !("receipt" in out && out.receipt.id === newId)) await removeReceiptFile(householdId, newId).catch(() => undefined);
  if (!("receipt" in out)) return fail(out.status, out.error);
  if (out.replaced) await removeUnusedCollectionReceipts(householdId, [out.replaced]);
  const receipt = out.receipt;
  return Response.json({ receipt });
}
