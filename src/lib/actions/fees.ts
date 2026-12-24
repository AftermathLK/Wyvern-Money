"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession, requireTransactionAccess } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { transactions } from "@/lib/db/schema";
import { FEE_KINDS, feeTagOf, isFeeTag } from "@/lib/finance/fees";
import { runAction, UserFacingError } from "./result";

/** As on the tax line: a transaction holds at most this many tags. */
const MAX_TAGS = 20;

const feeKindSchema = z.object({
  transactionId: z.uuid(),
  /** A kind, "none" = not a fee, null = let its wording decide again. */
  kind: z.enum([...FEE_KINDS, "none"]).nullable(),
});

/** Say what a transaction is as a fee (a `fee:` tag), that it isn't one, or let its wording decide again. */
export async function setFeeKindAction(input: z.input<typeof feeKindSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = feeKindSchema.parse(input);
    const { transaction: tx } = await requireTransactionAccess(auth, d.transactionId, "editor");
    const rest = (tx.tags ?? []).filter((t) => !isFeeTag(t));
    const tags = d.kind ? [...rest, feeTagOf(d.kind)] : rest;
    if (tags.length > MAX_TAGS) throw new UserFacingError(`A transaction holds at most ${MAX_TAGS} tags; remove one first.`);
    await db
      .update(transactions)
      .set({ tags, userModifiedAt: new Date(), userModifiedBy: auth.user.id, updatedAt: new Date() })
      .where(eq(transactions.id, tx.id));
    revalidatePath("/reports/fees");
    revalidatePath("/transactions");
    revalidatePath("/transactions/review");
    return { tags };
  });
}
