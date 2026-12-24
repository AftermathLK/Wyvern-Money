"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, requireSession, requireTransactionAccess } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { transactionReceipts } from "@/lib/db/schema";
import { removeReceiptFile } from "@/lib/receipts/store";
import { runAction, UserFacingError } from "./result";

const idSchema = z.object({ id: z.uuid() });

/** Delete a receipt: its row and its file. Editor access on its transaction's account. */
export async function deleteReceiptAction(input: z.input<typeof idSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const { id } = idSchema.parse(input);
    const [row] = await db
      .select({ id: transactionReceipts.id, transactionId: transactionReceipts.transactionId, fileName: transactionReceipts.fileName })
      .from(transactionReceipts)
      .where(and(eq(transactionReceipts.id, id), eq(transactionReceipts.householdId, auth.user.householdId)));
    if (!row) throw new UserFacingError("Unknown receipt.");
    try {
      await requireTransactionAccess(auth, row.transactionId, "editor");
    } catch (err) {
      if (err instanceof AuthorizationError) throw new UserFacingError("Unknown receipt.");
      throw err;
    }
    await db.delete(transactionReceipts).where(eq(transactionReceipts.id, row.id));
    await removeReceiptFile(auth.user.householdId, row.id);
    revalidatePath("/transactions");
    return { fileName: row.fileName };
  });
}
