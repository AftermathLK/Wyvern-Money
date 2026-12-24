"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAccountAccess, getHousehold, hasAccess, inactiveReason, recheckActiveAccounts, requireSession, type AuthContext } from "@/lib/auth/dal";
import { addDays, dayLabel, todayISO, type ISODate } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { importBatches, reconciliations, transactions } from "@/lib/db/schema";
import { lastStatement, pdfStatements, statementRows } from "@/lib/data/statements";
import { lockAccountGroups } from "@/lib/finance/merge";
import {
  BEFORE_PERIOD_DAYS,
  difference,
  lastRowDate,
  MAX_STATEMENT_ROWS,
  periodProblem,
  preTicked,
  printedToStored,
  RECONCILE_CLASSES,
  waitingBefore,
} from "@/lib/finance/reconcile";
import { formatCents, parseMoneyToCents, type Cents } from "@/lib/money";
import { runAction, UserFacingError } from "./result";

/**
 * Accounts → Statements: lock a reconciled statement, lock a PDF statement in one click, unlock the newest one.
 * Editor access on the account; another member's personal account is "Unknown account." Locked rows keep their
 * amount, date and account (the database refuses otherwise) and syncs, imports and merges leave them be.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");

function done() {
  revalidatePath("/accounts/statements");
  revalidatePath("/transactions");
}

const LOCK_TEXT = { archived: "This account is archived: restore it first.", merged: "Unknown account." };

async function editableAccount(auth: AuthContext, accountId: string) {
  const access = await getAccountAccess(auth, accountId);
  const a = access?.account;
  if (!a || inactiveReason(a) === "merged") throw new UserFacingError("Unknown account.");
  if (!hasAccess(access.accessLevel, "editor")) throw new UserFacingError("You can see this account but not lock its statements.");
  if (inactiveReason(a) === "archived") throw new UserFacingError(LOCK_TEXT.archived);
  if (!RECONCILE_CLASSES.has(a.accountClass)) throw new UserFacingError("Statements can be locked for checking, savings, cash and card accounts.");
  return a;
}

async function householdToday(auth: AuthContext): Promise<ISODate> {
  return todayISO((await getHousehold(auth.user.householdId)).timezone);
}

/**
 * Lock these rows as one statement, inside the caller's transaction (which holds the household's account-group lock
 * and has set the actor). Everything is checked again here: the dates, the chain, the rows and the sum to the cent.
 */
/** PDF statements lock in order: an older one waiting to be locked comes first. */
async function refuseOutOfOrder(trx: Tx, auth: AuthContext, accountId: string, closing: ISODate) {
  const previous = await lastStatement(trx, accountId);
  const waiting = await pdfStatements(trx, auth.user.householdId, [accountId]);
  const earlier = waitingBefore(
    waiting.map((p) => p.closingDate),
    previous?.closingDate ?? null,
    closing,
  );
  if (earlier) throw new UserFacingError(`Lock the PDF statement closing ${dayLabel(earlier, true)} first: statements lock in order.`);
}

async function commitLock(
  trx: Tx,
  auth: AuthContext,
  s: { accountId: string; periodStart: ISODate; closingDate: ISODate; openingCents: Cents; closingCents: Cents; ids: string[]; batchId: string | null },
  today: ISODate,
  currency: string,
) {
  // Archived or merged away since the page was read: every lock path passes here.
  await recheckActiveAccounts(trx, [s.accountId], LOCK_TEXT);
  if (s.batchId) await refuseOutOfOrder(trx, auth, s.accountId, s.closingDate);
  const previous = await lastStatement(trx, s.accountId);
  const problem = periodProblem({ periodStart: s.periodStart, closingDate: s.closingDate, today, lastClosing: previous?.closingDate ?? null });
  if (problem) throw new UserFacingError(problem);
  if (previous && s.openingCents !== previous.closingCents) {
    throw new UserFacingError("It must open with the last locked statement's closing balance.");
  }
  const ids = [...new Set(s.ids)];
  const rows = ids.length
    ? await trx
        .select({ id: transactions.id, amountCents: transactions.amountCents, date: transactions.date, status: transactions.status })
        .from(transactions)
        .where(and(inArray(transactions.id, ids), eq(transactions.accountId, s.accountId), isNull(transactions.reconciliationId)))
        .orderBy(transactions.id)
        .for("update")
    : [];
  if (rows.length !== ids.length) throw new UserFacingError("Some of those transactions changed or were locked meanwhile. Reload and try again.");
  if (rows.some((r) => r.status === "pending")) throw new UserFacingError("Pending transactions can't be locked: wait until they post.");
  const earliest = addDays(s.periodStart, -BEFORE_PERIOD_DAYS);
  const latest = lastRowDate(s.closingDate);
  if (rows.some((r) => r.date < earliest || r.date > latest)) throw new UserFacingError("Some of those transactions are dated too far from the statement.");
  const off = difference(s.openingCents, s.closingCents, rows.map((r) => r.amountCents));
  if (off !== 0) throw new UserFacingError(`It doesn't add up yet: ${formatCents(Math.abs(off), { currency })} to go.`);

  const [rec] = await trx
    .insert(reconciliations)
    .values({
      householdId: auth.user.householdId,
      accountId: s.accountId,
      periodStart: s.periodStart,
      closingDate: s.closingDate,
      openingBalanceCents: s.openingCents,
      closingBalanceCents: s.closingCents,
      importBatchId: s.batchId,
      lockedByUserId: auth.user.id,
    })
    .onConflictDoNothing()
    .returning({ id: reconciliations.id });
  if (!rec) throw new UserFacingError("A statement closing that day is already locked.");
  for (let i = 0; i < ids.length; i += 500) {
    await trx
      .update(transactions)
      .set({ reconciliationId: rec.id })
      .where(inArray(transactions.id, ids.slice(i, i + 500)));
  }
  return { id: rec.id, rows: ids.length };
}

const lockSchema = z.object({
  accountId: z.uuid(),
  periodStart: isoDate,
  closingDate: isoDate,
  /** As printed on the statement (a card's balance owed is positive). Ignored when a statement before it is locked. */
  opening: z.string().trim().max(32).nullable(),
  closing: z.string().trim().min(1, "Enter the closing balance.").max(32),
  transactionIds: z.array(z.uuid()).max(MAX_STATEMENT_ROWS),
  batchId: z.uuid().nullable().optional(),
});

/** Lock a statement the person ticked off to $0.00. */
export async function lockStatementAction(input: z.input<typeof lockSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = lockSchema.parse(input);
    const account = await editableAccount(auth, d.accountId);
    const today = await householdToday(auth);
    const typed = (v: string | null, what: string) => {
      const cents = v ? parseMoneyToCents(v) : null;
      if (cents === null) throw new UserFacingError(`Enter the ${what} balance, like 1,234.56.`);
      return printedToStored(cents, account.accountClass);
    };
    const res = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await setActor(trx, "person", auth.user.id);
      const previous = await lastStatement(trx, account.id);
      // A PDF statement's own balances, when it recorded them, are the statement's.
      const pdf = d.batchId ? (await pdfStatements(trx, auth.user.householdId, [account.id], d.batchId))[0] : undefined;
      if (d.batchId && !pdf) throw new UserFacingError("That PDF statement is gone or already locked.");
      const openingCents = previous ? previous.closingCents : (pdf?.openingCents ?? typed(d.opening, "opening"));
      const closingCents = pdf?.closingCents ?? typed(d.closing, "closing");
      return commitLock(
        trx,
        auth,
        { accountId: account.id, periodStart: d.periodStart, closingDate: pdf?.closingDate ?? d.closingDate, openingCents, closingCents, ids: d.transactionIds, batchId: pdf?.batchId ?? null },
        today,
        account.currency,
      );
    });
    done();
    return res;
  });
}

/**
 * A PDF statement proves itself: lock it with the rows it would open with ticked. When those don't add up (rows
 * it listed were already here and were skipped, or belong elsewhere), says how far off and nothing is locked.
 */
export async function lockPdfStatementAction(input: { batchId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const batchId = z.uuid().parse(input.batchId);
    const [batch] = await db
      .select({ accountId: sql<string | null>`coalesce(${importBatches.details}->'statement'->>'accountId', ${importBatches.accountId}::text)` })
      .from(importBatches)
      .where(and(eq(importBatches.id, batchId), eq(importBatches.householdId, auth.user.householdId)));
    // One on an account the caller can't see is never confirmed to exist.
    if (!batch?.accountId || !z.uuid().safeParse(batch.accountId).success || !(await getAccountAccess(auth, batch.accountId))) throw new UserFacingError("Unknown statement.");
    const account = await editableAccount(auth, batch.accountId);
    const today = await householdToday(auth);
    const res = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await setActor(trx, "person", auth.user.id);
      const pdf = (await pdfStatements(trx, auth.user.householdId, [account.id], batchId))[0];
      if (!pdf) throw new UserFacingError("That PDF statement is gone or already locked.");
      await refuseOutOfOrder(trx, auth, account.id, pdf.closingDate);
      if (!pdf.periodStart || pdf.openingCents === null || pdf.closingCents === null) {
        return { locked: false as const, offCents: null };
      }
      const { rows, truncated } = await statementRows(trx, account.id, pdf.periodStart, pdf.closingDate);
      if (truncated) throw new UserFacingError("Too many candidate rows to lock this PDF automatically. Review it manually.");
      const ids = preTicked(rows, { periodStart: pdf.periodStart, closingDate: pdf.closingDate, batchId });
      const picked = new Set(ids);
      const off = difference(pdf.openingCents, pdf.closingCents, rows.filter((r) => picked.has(r.id)).map((r) => r.amountCents));
      if (off !== 0) return { locked: false as const, offCents: Math.abs(off) };
      const r = await commitLock(
        trx,
        auth,
        { accountId: account.id, periodStart: pdf.periodStart, closingDate: pdf.closingDate, openingCents: pdf.openingCents, closingCents: pdf.closingCents, ids, batchId },
        today,
        account.currency,
      );
      return { locked: true as const, ...r };
    });
    if (res.locked) done();
    return res;
  });
}

/** Unlock the newest statement of an account: its rows can change again. Older ones stay locked. */
export async function unlockStatementAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const [rec] = await db
      .select({ accountId: reconciliations.accountId, closingDate: reconciliations.closingDate })
      .from(reconciliations)
      .where(and(eq(reconciliations.id, id), eq(reconciliations.householdId, auth.user.householdId)));
    if (!rec) throw new UserFacingError("Unknown statement.");
    const access = await getAccountAccess(auth, rec.accountId);
    if (!access) throw new UserFacingError("Unknown statement.");
    if (!hasAccess(access.accessLevel, "editor")) throw new UserFacingError("You can see this account but not unlock its statements.");
    const rows = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await setActor(trx, "person", auth.user.id);
      const last = await lastStatement(trx, rec.accountId);
      if (!last || last.closingDate !== rec.closingDate) {
        throw new UserFacingError("Unlock the newer statements first: each one starts where the one before it closed.");
      }
      // The rows first, while the statement exists (their history names it), then the statement.
      const freed = await trx
        .update(transactions)
        .set({ reconciliationId: null })
        .where(eq(transactions.reconciliationId, id))
        .returning({ id: transactions.id });
      await trx.delete(reconciliations).where(eq(reconciliations.id, id));
      return freed.length;
    });
    done();
    return { rows };
  });
}
