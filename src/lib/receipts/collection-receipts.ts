/**
 * Receipts behind a collection's cost lines (cron-safe). A receipt belongs to its collection and may back lines of
 * several items (one grading invoice for a batch); it goes once no line uses it, file and row. A whole collection
 * deleted takes the rows with it and leaves the files to the hourly sweep.
 */
import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import { db } from "@/lib/db";
import { collectionCosts, collectionReceipts } from "@/lib/db/schema";
import { removeReceiptFile } from "./store";

/** Remove these receipts where no cost line points at them any more. Call after the transaction that unlinked them. */
export async function removeUnusedCollectionReceipts(householdId: string, receiptIds: (string | null | undefined)[]): Promise<number> {
  const ids = [...new Set(receiptIds.filter((x): x is string => !!x))];
  if (!ids.length) return 0;
  const mine = and(eq(collectionReceipts.householdId, householdId), inArray(collectionReceipts.id, ids));
  const gone = await db.transaction(async (tx) => {
    // Locked first: an upload taking one of them (it holds a share lock) finishes before this decides, and the
    // delete below then reads a fresh snapshot that sees its line.
    await tx.select({ id: collectionReceipts.id }).from(collectionReceipts).where(mine).orderBy(asc(collectionReceipts.id)).for("update");
    return tx
      .delete(collectionReceipts)
      .where(and(mine, notExists(tx.select({ id: collectionCosts.id }).from(collectionCosts).where(eq(collectionCosts.receiptId, collectionReceipts.id)))))
      .returning({ id: collectionReceipts.id });
  });
  for (const r of gone) await removeReceiptFile(householdId, r.id);
  return gone.length;
}
