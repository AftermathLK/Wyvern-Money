// Cron-safe (no `server-only`): the refund alerts, the forecast and the books check read these as each person.
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, isoDateOf, type ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { expectedRefunds, households, transactions, users, type RefundStatus } from "@/lib/db/schema";
import { LATE_MATCH_DAYS, refundLate, refundSuggestions, type DepositRow, type RefundFacts, type RefundSuggestion } from "@/lib/finance/refunds";
import { toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

/**
 * Expected refunds, for whoever can see the charge: a refund is read only through its charge's account, so another
 * member's personal account's refunds never reach anyone else. The deposit that settles one is on that same account.
 */

/** Settled and dropped refunds stay listed this long. */
export const DONE_DAYS = 365;

export interface RefundSuggestionView extends RefundSuggestion {
  date: ISODate;
  payee: string;
  amountCents: Cents;
}

export interface RefundView {
  id: string;
  status: RefundStatus;
  amountCents: Cents;
  expectedBy: ISODate;
  note: string | null;
  /** Open and past its day. */
  late: boolean;
  charge: { id: string; date: ISODate; payee: string; amountCents: Cents; accountId: string; accountName: string; currency: string };
  /** A settled refund: the deposit (null when marked back by hand), what came back and when. */
  received: { transactionId: string | null; cents: Cents; date: ISODate | null } | null;
  /** Open ones: deposits on the charge's account that may be it, best first. */
  suggestions: RefundSuggestionView[];
  /** The viewer may change it (editor of the charge's account). */
  editable: boolean;
  createdBy: string | null;
  /** The viewer asked for it (refund alerts go to them). */
  mine: boolean;
  resolvedAt: string | null;
}

export interface RefundsData {
  open: RefundView[];
  /** Received or no longer expected, within `DONE_DAYS`, newest first. */
  done: RefundView[];
}

const nameOf = (a: AccessibleAccount) => a.customName || a.name;

/** Every refund on these accounts' charges, with what it needs for suggestions. */
async function loadRows(accounts: AccessibleAccount[]) {
  if (!accounts.length) return [];
  const charge = alias(transactions, "charge");
  return db
    .select({
      refund: expectedRefunds,
      chargeDate: charge.date,
      chargePayee: charge.payee,
      chargeCents: charge.amountCents,
      chargeAccountId: charge.accountId,
      chargeMerchantKey: charge.merchantKey,
      chargeCurrency: charge.currency,
      createdBy: users.displayName,
    })
    .from(expectedRefunds)
    .innerJoin(charge, eq(charge.id, expectedRefunds.transactionId))
    .leftJoin(users, eq(users.id, expectedRefunds.createdByUserId))
    .where(inArray(charge.accountId, accounts.map((a) => a.id)));
}

type Row = Awaited<ReturnType<typeof loadRows>>[number];

const factsOf = (r: Row): RefundFacts => ({
  id: r.refund.id,
  accountId: r.chargeAccountId,
  chargeDate: r.chargeDate,
  chargeCents: r.chargeCents,
  merchantKey: r.chargeMerchantKey,
  amountCents: r.refund.amountCents,
  expectedBy: r.refund.expectedBy,
});

/** Deposits that open refunds may be, and the deposits already settling a refund (household-wide ids only). */
async function depositsFor(householdId: string, open: RefundFacts[]): Promise<{ deposits: (DepositRow & { payee: string })[]; claimed: Set<string> }> {
  const claimedRows = await db
    .select({ id: expectedRefunds.receivedTransactionId })
    .from(expectedRefunds)
    .where(and(eq(expectedRefunds.householdId, householdId), isNotNull(expectedRefunds.receivedTransactionId)));
  const claimed = new Set(claimedRows.map((r) => r.id!));
  if (!open.length) return { deposits: [], claimed };
  const from = open.reduce((m, r) => (r.chargeDate < m ? r.chargeDate : m), open[0].chargeDate);
  const to = addDays(
    open.reduce((m, r) => (r.expectedBy > m ? r.expectedBy : m), open[0].expectedBy),
    LATE_MATCH_DAYS,
  );
  const rows = await db.execute<{ id: string; account_id: string; date: string; amount_cents: string; merchant_key: string | null; payee: string; is_transfer: boolean }>(
    sqlDeposits([...new Set(open.map((r) => r.accountId))], from, to),
  );
  return {
    deposits: rows.map((d) => ({
      id: d.id,
      accountId: d.account_id,
      date: d.date,
      amountCents: toCents(d.amount_cents),
      merchantKey: d.merchant_key,
      payee: d.payee,
      isTransfer: d.is_transfer,
    })),
    claimed,
  };
}

function sqlDeposits(accountIds: string[], from: ISODate, to: ISODate) {
  return sql`
    select t.id, t.account_id, t.date::text as date, t.amount_cents::text as amount_cents, t.merchant_key, t.payee, t.is_transfer
    from transactions t
    where t.account_id in (${sql.join(
      accountIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) and t.amount_cents > 0 and not t.is_transfer and t.date between ${from}::date and ${to}::date
  `;
}

/** The viewer's refunds in `scope`: open ones with their suggestions, then the settled ones of the last year. */
export async function getRefunds(auth: AuthContext, scope: Scope, today: ISODate): Promise<RefundsData> {
  const accounts = await listAccessibleAccounts(auth, scope, { includeArchived: true });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows = await loadRows(accounts);
  const openRows = rows.filter((r) => r.refund.status === "open");
  const { deposits, claimed } = await depositsFor(auth.user.householdId, openRows.map(factsOf));
  const depositById = new Map(deposits.map((d) => [d.id, d]));

  const view = (r: Row): RefundView => {
    const account = byId.get(r.chargeAccountId)!;
    const open = r.refund.status === "open";
    return {
      id: r.refund.id,
      status: r.refund.status,
      amountCents: r.refund.amountCents,
      expectedBy: r.refund.expectedBy,
      note: r.refund.note,
      late: open && refundLate(r.refund.expectedBy, today),
      charge: {
        id: r.refund.transactionId,
        date: r.chargeDate,
        payee: r.chargePayee,
        amountCents: r.chargeCents,
        accountId: r.chargeAccountId,
        accountName: nameOf(account),
        currency: r.chargeCurrency,
      },
      received:
        r.refund.status === "received"
          ? { transactionId: r.refund.receivedTransactionId, cents: r.refund.receivedCents ?? 0, date: r.refund.receivedOn }
          : null,
      suggestions: open
        ? refundSuggestions(factsOf(r), deposits, claimed).map((s) => {
            const d = depositById.get(s.transactionId)!;
            return { ...s, date: d.date, payee: d.payee, amountCents: d.amountCents };
          })
        : [],
      editable: account.accessLevel !== "viewer",
      createdBy: r.createdBy,
      mine: r.refund.createdByUserId === auth.user.id,
      resolvedAt: r.refund.resolvedAt?.toISOString() ?? null,
    };
  };

  const doneFrom = addDays(today, -DONE_DAYS);
  const [{ timeZone } = { timeZone: "UTC" }] = await db
    .select({ timeZone: households.timezone })
    .from(households)
    .where(eq(households.id, auth.user.householdId));
  const open = openRows
    .map(view)
    .sort((a, b) => Number(b.suggestions.length > 0) - Number(a.suggestions.length > 0) || a.expectedBy.localeCompare(b.expectedBy) || a.id.localeCompare(b.id));
  const done = rows
    .filter((r) => r.refund.status !== "open" && (r.refund.resolvedAt ? isoDateOf(r.refund.resolvedAt, timeZone) >= doneFrom : true))
    .map(view)
    .sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? "") || a.id.localeCompare(b.id));
  return { open, done };
}

/** For the Transactions page's button: refunds still expected, and how many of them may have arrived. */
export async function refundCounts(auth: AuthContext, scope: Scope, today: ISODate): Promise<{ open: number; arrived: number; late: number }> {
  const { open } = await getRefunds(auth, scope, today);
  return {
    open: open.length,
    arrived: open.filter((r) => r.suggestions.length > 0).length,
    late: open.filter((r) => r.late && !r.suggestions.length).length,
  };
}

export interface RefundMark {
  id: string;
  status: RefundStatus;
  role: "charge" | "deposit";
  amountCents: Cents;
  expectedBy: ISODate;
  note: string | null;
}

/** Each transaction on screen that is an expected refund's charge, or the deposit that settled one. */
export async function refundMarks(transactionIds: string[]): Promise<Map<string, RefundMark>> {
  const out = new Map<string, RefundMark>();
  if (!transactionIds.length) return out;
  for (let i = 0; i < transactionIds.length; i += 1000) {
    const ids = transactionIds.slice(i, i + 1000);
    const [charges, deposits] = await Promise.all([
      db
        .select({ r: expectedRefunds, tx: expectedRefunds.transactionId })
        .from(expectedRefunds)
        .where(inArray(expectedRefunds.transactionId, ids)),
      db
        .select({ r: expectedRefunds, tx: expectedRefunds.receivedTransactionId })
        .from(expectedRefunds)
        .where(inArray(expectedRefunds.receivedTransactionId, ids)),
    ]);
    const mark = (r: typeof expectedRefunds.$inferSelect, role: RefundMark["role"]): RefundMark => ({
      id: r.id,
      status: r.status,
      role,
      amountCents: r.amountCents,
      expectedBy: r.expectedBy,
      note: r.note,
    });
    for (const c of charges) out.set(c.tx, mark(c.r, "charge"));
    for (const d of deposits) if (d.tx) out.set(d.tx, mark(d.r, "deposit"));
  }
  return out;
}
