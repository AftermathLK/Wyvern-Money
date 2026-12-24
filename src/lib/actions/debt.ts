"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAccountAccess, requireSession } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { accounts } from "@/lib/db/schema";
import { DEBT_CLASSES, debtInfoSchema, type DebtInfo } from "@/lib/finance/debt";
import { runAction, UserFacingError } from "./result";

function done() {
  revalidatePath("/planning");
  revalidatePath("/accounts");
}

const detailsInput = debtInfoSchema.omit({ updatedAt: true });

/** Load a card or loan the person may edit (editor or owner of the account). */
async function editableDebt(accountId: string) {
  const auth = await requireSession();
  const { account } = await requireAccountAccess(auth, z.uuid().parse(accountId), "editor");
  if (!DEBT_CLASSES.has(account.accountClass)) throw new UserFacingError("Only cards and loans have debt details.");
  if (account.mergedIntoId) throw new UserFacingError("This feed is merged into another account: add the details there.");
  return account;
}

/**
 * A card's or loan's terms (rate, payment, kind, escrow, intro rate), kept in `accounts.metadata.debt`.
 * Fields that don't apply to the kind are dropped, so switching a loan to a card leaves no escrow behind.
 */
export async function saveDebtDetailsAction(input: { accountId: string; details: Omit<DebtInfo, "updatedAt"> }) {
  return runAction(async () => {
    const account = await editableDebt(input.accountId);
    const d = detailsInput.parse(input.details);
    const card = d.kind === "card";
    const hasIntro = card && d.introAprMilli != null && !!d.introThrough;
    if (card && (d.introAprMilli != null) !== !!d.introThrough) throw new UserFacingError("Give the intro rate and the month it ends, or neither.");
    const details: DebtInfo = {
      kind: d.kind,
      aprMilli: d.aprMilli,
      paymentCents: d.paymentCents,
      escrowCents: d.kind === "mortgage" && d.escrowCents ? d.escrowCents : null,
      introAprMilli: hasIntro ? d.introAprMilli : null,
      introThrough: hasIntro ? d.introThrough : null,
      paidInFull: card ? !!d.paidInFull : false,
      updatedAt: new Date().toISOString(),
    };
    await db
      .update(accounts)
      .set({ metadata: sql`jsonb_set(${accounts.metadata}, '{debt}', ${JSON.stringify(details)}::jsonb)`, updatedAt: new Date() })
      .where(eq(accounts.id, account.id));
    done();
    return null;
  });
}

/** Remove a card's or loan's terms: it leaves payoff plans until they're added again. */
export async function clearDebtDetailsAction(input: { accountId: string }) {
  return runAction(async () => {
    const account = await editableDebt(input.accountId);
    await db
      .update(accounts)
      .set({ metadata: sql`${accounts.metadata} - 'debt'`, updatedAt: new Date() })
      .where(eq(accounts.id, account.id));
    done();
    return null;
  });
}
