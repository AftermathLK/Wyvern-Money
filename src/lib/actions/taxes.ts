"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, requireSession, requireTransactionAccess } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { categories, taxLineEnum, transactions } from "@/lib/db/schema";
import { withTaxTag } from "@/lib/finance/tax";
import { runAction, UserFacingError } from "./result";

/**
 * Where money lands in the yearly tax summary: a category's tax line (family categories by any
 * member, as they may edit them; personal ones by their owner, another member's is "unknown"), or one
 * transaction's own `tax:<line>` tag (editor access on its account).
 */

const MAX_TAGS = 20;

function done() {
  for (const p of ["/taxes", "/budget/categories", "/transactions", "/transactions/review"]) revalidatePath(p);
}

const categoryLineSchema = z.object({
  categoryId: z.uuid(),
  taxLine: z.enum(taxLineEnum.enumValues).nullable(),
});

/** Put a category on a tax line (or take it off one). */
export async function setCategoryTaxLineAction(input: z.input<typeof categoryLineSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = categoryLineSchema.parse(input);
    const cat = await db.query.categories.findFirst({
      where: and(eq(categories.id, d.categoryId), eq(categories.householdId, auth.user.householdId)),
    });
    if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) {
      throw new AuthorizationError("Unknown category.");
    }
    await db.update(categories).set({ taxLine: d.taxLine, updatedAt: new Date() }).where(eq(categories.id, cat.id));
    done();
    return { taxLine: d.taxLine };
  });
}

const transactionLineSchema = z.object({
  transactionId: z.uuid(),
  /** A line, "none" to keep it out, or null to follow its category again. */
  taxLine: z.union([z.enum(taxLineEnum.enumValues), z.literal("none")]).nullable(),
});

/** Give one transaction its own tax line (a `tax:` tag), keep it out, or let its category decide again. */
export async function setTransactionTaxLineAction(input: z.input<typeof transactionLineSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = transactionLineSchema.parse(input);
    const { transaction: tx } = await requireTransactionAccess(auth, d.transactionId, "editor");
    const tags = withTaxTag(tx.tags ?? [], d.taxLine);
    if (tags.length > MAX_TAGS) throw new UserFacingError(`A transaction holds at most ${MAX_TAGS} tags; remove one first.`);
    await db
      .update(transactions)
      .set({ tags, userModifiedAt: new Date(), userModifiedBy: auth.user.id, updatedAt: new Date() })
      .where(eq(transactions.id, tx.id));
    done();
    return { tags };
  });
}
