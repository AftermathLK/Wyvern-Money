"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  getHousehold,
  recheckActiveAccounts,
  requireActiveAccount,
  requireSession,
  requireTransactionAccess,
  type AuthContext,
} from "@/lib/auth/dal";
import { todayISO, type ISODate } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { categories, rules, transactionReceipts, transactions } from "@/lib/db/schema";
import { afterLedgerSave } from "@/lib/finance/after-save";
import { currentBalance, lockAccounts, shiftBalance } from "@/lib/finance/entry-balance";
import { changeEntryBalance } from "@/lib/finance/statement-balance";
import { alertsWaitAgain, applyAgain, type GivenBackAlert } from "@/lib/email/ingest";
import { handOverShared, lockAccountGroups } from "@/lib/finance/merge";
import { categorize, learnFromUserEdit, loadCategorizationContext, memoryOwnerFor } from "@/lib/finance/categorize";
import { lockTransactionRows } from "@/lib/finance/row-locks";
import { insertPlannedSplits } from "@/lib/finance/splits";
import { CHANGED_MEANWHILE, sameVersion, shownVersionSchema } from "@/lib/finance/row-version";
import { entryAmountCents, entryDateProblem } from "@/lib/finance/entry-input";
import {
  entryMovesBalance,
  isManualEntry,
  isSameEntry,
  MANUAL_ID_PREFIX,
} from "@/lib/finance/manual-entries";
import { isEmailAlertRow } from "@/lib/email/plan";
import { removeReceiptFile } from "@/lib/receipts/store";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { dissolvePair } from "@/lib/finance/transfers";
import type { Cents } from "@/lib/money";
import { runAction, UserFacingError } from "./result";

/**
 * Transactions entered by hand: cash spending, a purchase the bank feed missed, a correction. See
 * `finance/manual-entries.ts` for how they move a manual account's balance. Only rows entered by
 * hand can be changed or deleted here; synced and imported rows keep their bank's amount and date
 * (they can be excluded, or an import undone).
 */

/** About a billion dollars: anything bigger is a typo. */
const MAX_ENTRY_CENTS = 100_000_000_000;

const entrySchema = z.object({
  accountId: z.uuid(),
  date: z.string().max(10),
  amount: z.string().max(32),
  direction: z.enum(["out", "in"]),
  payee: z.string().max(200),
  categoryId: z.uuid().nullable(),
  notes: z.string().max(2000).nullable(),
});

export type EntryInput = z.input<typeof entrySchema>;

/** What the form shows after a save: where the entry landed and what it did to the balance. */
export interface EntryResult {
  id: string;
  date: ISODate;
  /** The account's balance after the change, when the entry moves it. */
  balanceCents: Cents | null;
  /** A balance recorded after the entry's day already counts it (the current balance stayed). */
  countedOn: ISODate | null;
  /** The row's version after an edit (what the next edit dialog sends back). */
  version?: number;
}

/** Stored on a hand entry: who entered it, and whether it moved its account's balance. */
interface EntryPayload {
  enteredBy: string;
  movesBalance: boolean;
}

const movedBalance = (payload: unknown) => (payload as Partial<EntryPayload> | null)?.movesBalance === true;

function done() {
  for (const p of ["/transactions", "/transactions/review", "/accounts", "/accounts/coverage", "/overview", "/budget", "/reports", "/recurring"]) revalidatePath(p);
}

const ENTRY_TEXT = {
  archived: "This account is archived. Restore it to add transactions.",
  merged: "This feed is merged into another account. Add the transaction there.",
};

/** The account an entry already sits in: archived or merged away, its entries stay as they are. */
const HELD_TEXT = {
  archived: "This transaction's account is archived. Restore the account to change it.",
  merged: "This transaction's account is merged into another one, so it can't be changed here.",
};

/** An account the caller may add entries to: editor or owner, not archived, not a merged feed. */
async function entryAccount(auth: AuthContext, accountId: string) {
  const { account } = await requireActiveAccount(auth, accountId, "editor", ENTRY_TEXT);
  return account;
}

/** A category the caller may assign: family, or their own personal one. */
async function assignableCategory(auth: AuthContext, categoryId: string | null) {
  if (!categoryId) return null;
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  // Another member's personal one is never confirmed to exist.
  if (!cat || (cat.scope === "personal" && cat.ownerUserId !== auth.user.id)) throw new AuthorizationError("Unknown category.");
  return cat;
}

async function checkEntry(auth: AuthContext, input: EntryInput) {
  const d = entrySchema.parse(input);
  const household = await getHousehold(auth.user.householdId);
  const dateProblem = entryDateProblem(d.date, todayISO(household.timezone));
  if (dateProblem) throw new UserFacingError(dateProblem);
  const amountCents = entryAmountCents(d.amount, d.direction);
  if (amountCents === null) throw new UserFacingError("Enter an amount above zero, like 12.50.");
  if (Math.abs(amountCents) > MAX_ENTRY_CENTS) throw new UserFacingError("That amount is too large.");
  const payee = d.payee.trim().replace(/\s+/g, " ");
  if (!payee) throw new UserFacingError("Enter who it was paid to or received from.");
  if (payee.length > 120) throw new UserFacingError("Keep the payee under 120 characters.");
  const notes = d.notes?.trim() || null;
  if (notes && notes.length > 1000) throw new UserFacingError("Keep the notes under 1,000 characters.");
  const account = await entryAccount(auth, d.accountId);
  const category = await assignableCategory(auth, d.categoryId);
  return { account, date: d.date, amountCents, payee, notes, category };
}

/** The other side of a transfer this row is leaving, as in "Not a transfer". Both are locked already (`lockEntry`, in id order). */
async function releasePartner(trx: Tx, row: { id: string; transferPairId: string | null }) {
  if (row.transferPairId) await dissolvePair(trx, row.id);
}

async function learn(
  trx: Tx,
  auth: AuthContext,
  p: { merchantKey: string; payee: string; category: typeof categories.$inferSelect; visibility: "personal" | "shared" },
) {
  if (!p.merchantKey) return;
  await learnFromUserEdit(trx, {
    householdId: auth.user.householdId,
    merchantKey: p.merchantKey,
    categoryId: p.category.id,
    cleanPayee: p.payee,
    ownerUserId: memoryOwnerFor(auth.user.id, p.category.scope, p.visibility),
  });
}

/**
 * Add a transaction by hand to an account the caller can edit. `entryId` is made by the open form and kept when Add is
 * pressed again: an entry already saved under it (its answer was lost on the way back) is confirmed, never added twice.
 */
export async function addTransactionAction(input: EntryInput & { entryId: string }) {
  return runAction<EntryResult>(async () => {
    const auth = await requireSession();
    const externalId = `${MANUAL_ID_PREFIX}${z.uuid().parse(input.entryId).toLowerCase()}`;
    const e = await checkEntry(auth, input);
    const householdId = auth.user.householdId;
    const merchantKey = normalizeMerchant(e.payee).key;
    // Rules and merchant memory suggest a category when none was picked, exactly as for imports.
    const ctx = await loadCategorizationContext(db, householdId, merchantKey ? [merchantKey] : []);
    const auto = categorize(ctx, { accountId: e.account.id, amountCents: e.amountCents, description: e.payee });
    const moves = entryMovesBalance(e.account);
    const payload: EntryPayload = { enteredBy: auth.user.id, movesBalance: moves };
    // A rule's split, unless the person picked a category.
    const split = e.category ? null : auto.split;

    const saved = await db.transaction(async (trx) => {
      // Two tries of one entry take turns, whatever account each names; the later one finds the first's row.
      await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`dm-entry:${externalId}`}, 0))`);
      const [before] = await trx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.householdId, householdId),
            eq(transactions.externalId, externalId),
            sql`${transactions.rawPayload}->>'enteredBy' = ${auth.user.id}`,
          ),
        );
      if (before) {
        const same = isSameEntry(before, { ...e, accountId: e.account.id, categoryId: e.category?.id ?? null });
        return same ? { id: before.id, countedOn: null, balanceCents: moves ? await currentBalance(trx, e.account.id) : null } : null;
      }
      await setActor(trx, "person", auth.user.id);
      if (moves) await lockAccounts(trx, [e.account.id]);
      await recheckActiveAccounts(trx, [e.account.id], ENTRY_TEXT);
      const [row] = await trx
        .insert(transactions)
        .values({
          householdId,
          accountId: e.account.id,
          externalId,
          date: e.date,
          amountCents: e.amountCents,
          currency: e.account.currency,
          rawDescription: e.payee,
          payee: e.payee,
          merchantKey: merchantKey || null,
          categoryId: e.category ? e.category.id : auto.categoryId,
          isSplit: !!split,
          categorizedBy: e.category ? "user" : auto.categorizedBy,
          needsReview: e.category ? false : !!auto.categoryId && auto.needsReview,
          notes: e.notes,
          tags: auto.tags,
          // A category the person picked wins over a rule that calls it a transfer.
          isTransfer: e.category ? false : auto.isTransfer,
          isExcluded: auto.isExcluded,
          status: "posted",
          rawPayload: payload,
          userModifiedAt: new Date(),
          userModifiedBy: auth.user.id,
        })
        .returning({ id: transactions.id });
      if (split) await insertPlannedSplits(trx, [{ transactionId: row.id, amountCents: e.amountCents, parts: split }]);
      for (const ruleId of auto.matchedRuleIds) {
        await trx
          .update(rules)
          .set({ matchCount: sql`${rules.matchCount} + 1`, lastMatchedAt: new Date() })
          .where(eq(rules.id, ruleId));
      }
      if (e.category) await learn(trx, auth, { merchantKey, payee: e.payee, category: e.category, visibility: e.account.visibility });
      const plan = moves ? await shiftBalance(trx, e.account.id, e.date, e.amountCents) : null;
      return {
        id: row.id,
        countedOn: plan && !plan.current ? plan.countedOn : null,
        balanceCents: moves ? await currentBalance(trx, e.account.id) : null,
      };
    });
    if (!saved) {
      done();
      throw new UserFacingError("Your first try was saved after all, with what you had typed then. Close this form and edit that transaction instead.");
    }

    await afterLedgerSave(householdId, [e.account.id], e.date);
    done();
    return { ...saved, date: e.date };
  });
}

/**
 * Lock the row and its transfer partner (in id order) and check the row is still the one the change was
 * worked out from (its balance reversal included): the version read before the lock, and the one the
 * dialog showed. Any change raises it, a new or dissolved pair included.
 */
async function lockEntry(trx: Tx, before: typeof transactions.$inferSelect, shown: number | null | undefined) {
  const locked = await lockTransactionRows(trx, before.householdId, [before.id, before.transferPairId]);
  const now = locked.find((r) => r.id === before.id);
  if (!now || !sameVersion(now.version, before.version, shown)) throw new UserFacingError(CHANGED_MEANWHILE);
}
/** Change a transaction entered by hand: account, date, amount, payee, category, notes. */
export async function updateManualTransactionAction(input: EntryInput & { id: string; version?: number | null }) {
  return runAction<EntryResult>(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const shown = shownVersionSchema.parse(input.version);
    const { transaction: tx, account: from } = await requireTransactionAccess(auth, id, "editor");
    if (!isManualEntry(tx.externalId)) {
      throw new UserFacingError("Only transactions entered by hand can be changed here. Synced and imported ones keep the bank's amount and date.");
    }
    const e = await checkEntry(auth, input);
    if (tx.isSplit && e.amountCents !== tx.amountCents) {
      throw new UserFacingError("This transaction is split. Remove the split before changing its amount.");
    }
    const moved = movedBalance(tx.rawPayload) && entryMovesBalance(from);
    const moves = entryMovesBalance(e.account);
    const reshaped = e.amountCents !== tx.amountCents || e.date !== tx.date || e.account.id !== tx.accountId;
    if (reshaped && tx.reconciliationId) {
      throw new UserFacingError("This transaction is in a locked statement, so its amount, date and account stay as they are. Unlock the statement first.");
    }
    const merchantKey = normalizeMerchant(e.payee).key;
    const categoryChanged = !tx.isSplit && (e.category?.id ?? null) !== tx.categoryId;

    const alerts: GivenBackAlert[] = [];
    const saved = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await setActor(trx, "person", auth.user.id);
      await lockAccounts(trx, [...(moved ? [from.id] : []), ...(moves ? [e.account.id] : [])]);
      await recheckActiveAccounts(trx, [from.id], HELD_TEXT);
      await recheckActiveAccounts(trx, [e.account.id], ENTRY_TEXT);
      await lockEntry(trx, tx, shown);
      // Before the row changes: balances recorded since the entry was added count it, whatever it said.
      const to = { date: e.date, cents: e.amountCents };
      if (moved && reshaped && !(moves && e.account.id === from.id)) await changeEntryBalance(trx, from.id, tx.id, null);
      const landed = moves && reshaped ? await changeEntryBalance(trx, e.account.id, tx.id, to) : null;
      // An alert that had found its purchase here is for the card it was on.
      if (e.account.id !== from.id) alerts.push(...(await alertsWaitAgain(trx, [tx.id])));
      // A transfer pair no longer fits once one side's amount, day or account changes.
      if (reshaped && tx.transferPairId) await releasePartner(trx, tx);
      const payload: EntryPayload = { enteredBy: (tx.rawPayload as Partial<EntryPayload> | null)?.enteredBy ?? auth.user.id, movesBalance: reshaped ? moves : movedBalance(tx.rawPayload) };
      const [row] = await trx
        .update(transactions)
        .set({
          accountId: e.account.id,
          date: e.date,
          amountCents: e.amountCents,
          currency: e.account.currency,
          rawDescription: e.payee,
          payee: e.payee,
          merchantKey: merchantKey || null,
          notes: e.notes,
          ...(categoryChanged
            ? { categoryId: e.category?.id ?? null, categorizedBy: e.category ? ("user" as const) : ("none" as const), needsReview: false }
            : {}),
          ...(reshaped && tx.transferPairId && !tx.transferUserSet ? { isTransfer: false } : {}),
          rawPayload: payload,
          userModifiedAt: new Date(),
          userModifiedBy: auth.user.id,
          updatedAt: new Date(),
        })
        .where(eq(transactions.id, tx.id))
        .returning({ version: transactions.version });
      if (categoryChanged && e.category) {
        await learn(trx, auth, { merchantKey, payee: e.payee, category: e.category, visibility: e.account.visibility });
      }
      return {
        countedOn: landed?.countedOn ?? null,
        balanceCents: moves ? await currentBalance(trx, e.account.id) : null,
        version: row.version,
      };
    });

    if (reshaped) await afterLedgerSave(auth.user.householdId, [from.id, e.account.id], e.date < tx.date ? e.date : tx.date);
    await applyAgain(alerts);
    done();
    return { ...saved, id: tx.id, date: e.date };
  });
}

/**
 * Delete a transaction entered by hand, or one recorded from a bank alert email (until a statement
 * import confirms it). Its balance change, splits and transfer link go with it; the email is not
 * read again. An alert that had found its purchase in an entry typed before it is recorded itself then (`alerts`: how many).
 */
export async function deleteManualTransactionAction(input: { id: string; version?: number | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const shown = shownVersionSchema.parse(input.version);
    const { transaction: tx, account } = await requireTransactionAccess(auth, id, "editor");
    const fromEmail = isEmailAlertRow(tx.externalId);
    if (!isManualEntry(tx.externalId) && !fromEmail) {
      throw new UserFacingError("Only transactions entered by hand or recorded from an email alert can be deleted. Exclude this one from totals instead.");
    }
    if (tx.reconciliationId) {
      throw new UserFacingError("This transaction is in a locked statement and can't be deleted. Unlock the statement first.");
    }
    if (fromEmail && tx.status === "reconciled") {
      throw new UserFacingError("An imported statement confirmed this one. Undo that import instead, or exclude it from totals.");
    }
    const moved = movedBalance(tx.rawPayload) && entryMovesBalance(account);
    // Its receipt rows go with it (cascade); a person deleting it means the files too, not in 30 days.
    const receipts = await db
      .select({ id: transactionReceipts.id, householdId: transactionReceipts.householdId })
      .from(transactionReceipts)
      .where(eq(transactionReceipts.transactionId, tx.id));
    const alerts: GivenBackAlert[] = [];
    const removed = await db.transaction(async (trx) => {
      await lockAccountGroups(trx, auth.user.householdId);
      await setActor(trx, "person", auth.user.id);
      if (moved) await lockAccounts(trx, [account.id]);
      await recheckActiveAccounts(trx, [account.id], HELD_TEXT);
      await lockEntry(trx, tx, shown);
      const left = moved ? await changeEntryBalance(trx, account.id, tx.id, null) : null;
      // A bank feed of the account that matched the entry still has it: the row is the feed's from now on.
      const banks = !(await handOverShared(trx, [tx.id])).length;
      if (!banks) {
        if (!fromEmail) alerts.push(...(await alertsWaitAgain(trx, [tx.id])));
        await releasePartner(trx, tx);
        await trx.delete(transactions).where(eq(transactions.id, tx.id));
      }
      return {
        banks,
        balanceCents: moved ? await currentBalance(trx, account.id) : null,
        countedOn: left?.countedOn ?? null,
      };
    });
    await afterLedgerSave(auth.user.householdId, [account.id], null);
    if (!removed.banks) for (const r of receipts) await removeReceiptFile(r.householdId, r.id).catch(() => undefined);
    const recorded = await applyAgain(alerts);
    done();
    return { ...removed, alerts: recorded };
  });
}
