"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, requireSession, requireTransactionAccess, type AuthContext } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { expectedRefunds, transactions } from "@/lib/db/schema";
import { refundEntryProblem } from "@/lib/finance/refunds";
import { runAction, UserFacingError } from "./result";

function done() {
  revalidatePath("/transactions");
  revalidatePath("/transactions/refunds");
  revalidatePath("/recurring/forecast");
}

const isoDate = z.iso.date();
const cents = z.number().int().min(1).max(100_000_000_000);
const note = z.string().trim().max(200).optional();

/** A refund the person may change: they edit the charge's account (one they can't see is "Unknown refund."). */
async function editableRefund(auth: AuthContext, refundId: string) {
  const [refund] = await db
    .select()
    .from(expectedRefunds)
    .where(and(eq(expectedRefunds.id, z.uuid().parse(refundId)), eq(expectedRefunds.householdId, auth.user.householdId)));
  if (!refund) throw new UserFacingError("Unknown refund.");
  let access: Awaited<ReturnType<typeof requireTransactionAccess>>;
  try {
    access = await requireTransactionAccess(auth, refund.transactionId, "viewer");
  } catch (err) {
    if (err instanceof AuthorizationError) throw new UserFacingError("Unknown refund.");
    throw err;
  }
  if (access.accessLevel === "viewer") throw new UserFacingError("You can see this account but not change it.");
  return { refund, charge: access.transaction };
}

const expectSchema = z.object({ transactionId: z.uuid(), amountCents: cents, expectedBy: isoDate, note });

/** Mark a charge as expecting a refund (or change what's expected while it's still open). */
export async function expectRefundAction(input: z.input<typeof expectSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = expectSchema.parse(input);
    const { transaction: tx } = await requireTransactionAccess(auth, d.transactionId, "editor");
    if (tx.isTransfer) throw new UserFacingError("A transfer between your own accounts doesn't come back as a refund.");
    const problem = refundEntryProblem(d, tx);
    if (problem) throw new UserFacingError(problem.message);
    const [existing] = await db.select().from(expectedRefunds).where(eq(expectedRefunds.transactionId, tx.id));
    if (existing && existing.status !== "open") throw new UserFacingError("This charge's refund is already settled: reopen it first.");
    const values = { amountCents: d.amountCents, expectedBy: d.expectedBy, note: d.note || null, updatedAt: new Date() };
    if (existing) await db.update(expectedRefunds).set(values).where(eq(expectedRefunds.id, existing.id));
    else await db.insert(expectedRefunds).values({ householdId: auth.user.householdId, transactionId: tx.id, createdByUserId: auth.user.id, ...values });
    done();
    return null;
  });
}

const confirmSchema = z.object({ refundId: z.uuid(), depositId: z.uuid() });

/** This deposit is the refund: it settles it (a deposit settles one refund at most). */
export async function confirmRefundAction(input: z.input<typeof confirmSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = confirmSchema.parse(input);
    const { refund, charge } = await editableRefund(auth, d.refundId);
    if (refund.status !== "open") throw new UserFacingError("This refund is already settled.");
    const [deposit] = await db.select().from(transactions).where(and(eq(transactions.id, d.depositId), eq(transactions.householdId, auth.user.householdId)));
    // A refund comes back to the account the charge was paid from.
    if (!deposit || deposit.accountId !== charge.accountId) throw new UserFacingError("That deposit isn't on this charge's account.");
    if (deposit.amountCents <= 0 || deposit.isTransfer) throw new UserFacingError("Only money coming in can settle a refund.");
    if (deposit.date < charge.date) throw new UserFacingError("That deposit came before the charge.");
    const [taken] = await db.select({ id: expectedRefunds.id }).from(expectedRefunds).where(eq(expectedRefunds.receivedTransactionId, deposit.id));
    if (taken) throw new UserFacingError("That deposit already settles another refund.");
    await db
      .update(expectedRefunds)
      .set({
        status: "received",
        receivedTransactionId: deposit.id,
        receivedCents: deposit.amountCents,
        receivedOn: deposit.date,
        resolvedAt: new Date(),
        resolvedByUserId: auth.user.id,
        updatedAt: new Date(),
      })
      .where(and(eq(expectedRefunds.id, refund.id), eq(expectedRefunds.status, "open")));
    done();
    return null;
  });
}

const byHandSchema = z.object({ refundId: z.uuid(), amountCents: cents, date: isoDate });

/** Back some other way (cash, store credit, another account): recorded by hand, no deposit. */
export async function markRefundReceivedAction(input: z.input<typeof byHandSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = byHandSchema.parse(input);
    const { refund, charge } = await editableRefund(auth, d.refundId);
    if (refund.status !== "open") throw new UserFacingError("This refund is already settled.");
    if (d.amountCents > -charge.amountCents) throw new UserFacingError("A refund can't be more than the charge.");
    if (d.date < charge.date) throw new UserFacingError("The date can't be before the charge.");
    await db
      .update(expectedRefunds)
      .set({
        status: "received",
        receivedTransactionId: null,
        receivedCents: d.amountCents,
        receivedOn: d.date,
        resolvedAt: new Date(),
        resolvedByUserId: auth.user.id,
        updatedAt: new Date(),
      })
      .where(eq(expectedRefunds.id, refund.id));
    done();
    return null;
  });
}

const idSchema = z.object({ refundId: z.uuid() });

/** No longer expected (the store said no, or it isn't worth chasing). */
export async function cancelRefundAction(input: z.input<typeof idSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const { refund } = await editableRefund(auth, idSchema.parse(input).refundId);
    if (refund.status !== "open") throw new UserFacingError("This refund is already settled.");
    await db
      .update(expectedRefunds)
      .set({ status: "cancelled", resolvedAt: new Date(), resolvedByUserId: auth.user.id, updatedAt: new Date() })
      .where(eq(expectedRefunds.id, refund.id));
    done();
    return null;
  });
}

/** Expected again: what settled it is forgotten (the deposit stays as it is). */
export async function reopenRefundAction(input: z.input<typeof idSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const { refund } = await editableRefund(auth, idSchema.parse(input).refundId);
    await db
      .update(expectedRefunds)
      .set({ status: "open", receivedTransactionId: null, receivedCents: null, receivedOn: null, resolvedAt: null, resolvedByUserId: null, updatedAt: new Date() })
      .where(eq(expectedRefunds.id, refund.id));
    done();
    return null;
  });
}

/** Forget it: the charge and any deposit stay as they are. */
export async function deleteRefundAction(input: z.input<typeof idSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const { refund } = await editableRefund(auth, idSchema.parse(input).refundId);
    await db.delete(expectedRefunds).where(eq(expectedRefunds.id, refund.id));
    done();
    return null;
  });
}
