import { createHash, randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { AuthorizationError, getAuth, hasAccess, requireTransactionAccess } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { transactionReceipts, transactions } from "@/lib/db/schema";
import { isSameOrigin } from "@/lib/http/same-origin";
import { loggableError } from "@/lib/log-error";
import { cleanFileName, isUuid, MAX_RECEIPT_BYTES, MAX_RECEIPTS_PER_TRANSACTION, sniffReceiptType, stripJpegMetadata } from "@/lib/receipts/format";
import { receiptsUnavailable, removeReceiptFile, writeReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Attach a receipt (`file`) to a transaction (`transactionId`): editor access on its account. The
 * bytes decide what it is (JPEG or PDF); a JPEG loses its EXIF/GPS. The browser shrinks photos first.
 * Excluded from the proxy matcher, like backup restores, so the upload isn't buffered twice.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail(403, "Bad origin");
  const auth = await getAuth();
  if (!auth) return fail(401, "Not signed in");

  const length = Number(req.headers.get("content-length"));
  if (!length) return fail(411, "Choose a file.");
  if (length > MAX_RECEIPT_BYTES + 64 * 1024) return fail(413, "That file is over 10 MB.");

  const form = await req.formData().catch(() => null);
  const transactionId = form?.get("transactionId");
  const file = form?.get("file");
  if (typeof transactionId !== "string" || !isUuid(transactionId)) return fail(404, "Unknown transaction.");
  if (!(file instanceof File) || !file.size) return fail(400, "Choose a file.");

  // Someone who can't see it learns nothing; someone who only views it is told so.
  let level;
  try {
    ({ accessLevel: level } = await requireTransactionAccess(auth, transactionId, "viewer"));
  } catch (err) {
    if (err instanceof AuthorizationError) return fail(404, "Unknown transaction.");
    throw err;
  }
  if (!hasAccess(level, "editor")) return fail(403, "You can view this transaction but not add to it.");
  const unavailable = await receiptsUnavailable();
  if (unavailable) return fail(503, unavailable);

  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_RECEIPT_BYTES) return fail(413, "That file is over 10 MB.");
  const type = sniffReceiptType(bytes);
  if (!type) return fail(415, "Only photos and PDFs can be attached.");
  if (type === "image/jpeg") {
    const clean = stripJpegMetadata(bytes);
    if (!clean) return fail(415, "That photo couldn't be read.");
    bytes = clean;
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const mine = and(eq(transactionReceipts.transactionId, transactionId), eq(transactionReceipts.householdId, auth.user.householdId));
  const [{ n }] = await db.select({ n: count() }).from(transactionReceipts).where(mine);
  if (n >= MAX_RECEIPTS_PER_TRANSACTION) return fail(409, `A transaction can have ${MAX_RECEIPTS_PER_TRANSACTION} receipts at most.`);
  const [same] = await db.select({ id: transactionReceipts.id }).from(transactionReceipts).where(and(mine, eq(transactionReceipts.sha256, sha256)));
  if (same) return fail(409, "That file is already attached to this transaction.");

  const id = randomUUID();
  const fileName = cleanFileName(file.name, type);
  try {
    await writeReceiptFile(auth.user.householdId, id, bytes);
  } catch (err) {
    console.error("[receipts] write failed", { id, ...loggableError(err) });
    return fail(500, "The receipt couldn't be saved. The server log has the details.");
  }
  let committing = false;
  const result = await db.transaction(async (tx) => {
    const [parent] = await tx.select({ id: transactions.id }).from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.householdId, auth.user.householdId)))
      .for("update");
    if (!parent) return { error: "The transaction changed. Reload and try again." };
    const [{ n }] = await tx.select({ n: count() }).from(transactionReceipts).where(mine);
    if (n >= MAX_RECEIPTS_PER_TRANSACTION) return { error: `A transaction can have ${MAX_RECEIPTS_PER_TRANSACTION} receipts at most.` };
    const [row] = await tx
      .insert(transactionReceipts)
      .values({ id, householdId: auth.user.householdId, transactionId, uploadedByUserId: auth.user.id, fileName, contentType: type, sizeBytes: bytes.length, sha256 })
      .onConflictDoNothing()
      .returning({
        id: transactionReceipts.id,
        fileName: transactionReceipts.fileName,
        contentType: transactionReceipts.contentType,
        sizeBytes: transactionReceipts.sizeBytes,
        createdAt: transactionReceipts.createdAt,
      });
    committing = true;
    return row ? { row } : { error: "That file is already attached to this transaction." };
  }).catch(async (err: unknown) => {
    // Thrown inside, before the commit: rolled back, so the file goes. A failed commit may still have saved the
    // row: the file stays, and the hourly sweep removes it if no row names it.
    if (!committing) await removeReceiptFile(auth.user.householdId, id).catch(() => undefined);
    throw err;
  });
  if (!result.row) {
    await removeReceiptFile(auth.user.householdId, id);
    return fail(409, result.error);
  }
  return Response.json({ receipt: result.row });
}
