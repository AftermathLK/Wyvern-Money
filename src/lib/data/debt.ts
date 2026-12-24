import { and, asc, eq, gt, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { hasAccess, listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, addMonths, diffDays, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { accountBalanceSnapshots, transactions, type AccountClass } from "@/lib/db/schema";
import { DEBT_CLASSES, debtOf, defaultDebtKind, type DebtInfo, type DebtKind } from "@/lib/finance/debt";
import { divideCents, sumCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

/** Months of payments the payment hint averages (whole months before this one). */
const HINT_MONTHS = 3;
/** A paydown hint needs real balances at least this far apart, from within this window. */
const PAYDOWN_MIN_DAYS = 60;
const PAYDOWN_WINDOW_DAYS = 120;

/** A suggestion for the payment field, from the account's own history. */
export interface PaymentHint {
  /** payments: what went into the account; paydown: how fast the balance owed fell (loans). */
  kind: "payments" | "paydown";
  monthlyCents: Cents;
  months: number;
}

export interface DebtAccount {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
  accountClass: AccountClass;
  currency: string;
  /** What is owed now (positive); 0 or less = paid off or in credit. */
  owedCents: Cents;
  kind: DebtKind;
  details: DebtInfo | null;
  canEdit: boolean;
  hint: PaymentHint | null;
}

export interface DebtPlannerData {
  today: ISODate;
  /** The first payment plans count: next month. */
  firstMonth: ISOMonth;
  debts: DebtAccount[];
}

const isDebt = (a: AccessibleAccount) => DEBT_CLASSES.has(a.accountClass) && !a.isHidden;

/**
 * The viewer's cards and loans in the scope (not archived, hidden or merged away), with their terms and
 * a payment hint each. Everything comes from accounts the viewer can see: the DAL's account list, then
 * only those accounts' transactions and balances.
 */
export async function getDebtPlannerData(auth: AuthContext, scope: Scope, today: ISODate): Promise<DebtPlannerData> {
  const list = (await listAccessibleAccounts(auth, scope)).filter(isDebt);
  const hints = await loadHints(list, today);
  const debts = list.map(
    (a): DebtAccount => {
      const details = debtOf(a.metadata);
      return {
        id: a.id,
        name: a.customName || a.name,
        institution: a.institutionName,
        mask: a.mask,
        accountClass: a.accountClass,
        currency: a.currency,
        owedCents: -a.currentBalanceCents,
        kind: details?.kind ?? defaultDebtKind(a.accountClass, a.subtype, a.customName || a.name),
        details,
        canEdit: hasAccess(a.accessLevel, "editor"),
        hint: hints.get(a.id) ?? null,
      };
    },
  );
  return { today, firstMonth: addMonths(today.slice(0, 7), 1), debts };
}

/**
 * Per account: the average monthly payment of the last whole months (positive rows that are linked
 * transfers or read like a payment), else, for loans, how fast real balances fell over 2–4 months.
 */
async function loadHints(list: AccessibleAccount[], today: ISODate): Promise<Map<string, PaymentHint>> {
  const out = new Map<string, PaymentHint>();
  if (!list.length) return out;
  const ids = list.map((a) => a.id);
  const thisMonth = monthStart(today.slice(0, 7));
  const from = monthStart(addMonths(today.slice(0, 7), -HINT_MONTHS));

  const paid = await db
    .select({ accountId: transactions.accountId, cents: sql<string>`sum(${transactions.amountCents})`, rows: sql<number>`count(*)::int` })
    .from(transactions)
    .where(
      and(
        inArray(transactions.accountId, ids),
        gte(transactions.date, from),
        lt(transactions.date, thisMonth),
        gt(transactions.amountCents, 0),
        eq(transactions.isExcluded, false),
        ne(transactions.status, "pending"),
        or(eq(transactions.isTransfer, true), sql`${transactions.rawDescription} ~* '(payment|pmt|thank you|autopay)'`),
      ),
    )
    .groupBy(transactions.accountId);
  for (const p of paid) {
    if (p.rows < 2) continue;
    out.set(p.accountId, { kind: "payments", monthlyCents: divideCents(Number(p.cents), HINT_MONTHS), months: HINT_MONTHS });
  }

  const loans = list.filter((a) => a.accountClass !== "credit_card" && !out.has(a.id)).map((a) => a.id);
  if (!loans.length) return out;
  const snaps = await db
    .select({ accountId: accountBalanceSnapshots.accountId, date: accountBalanceSnapshots.snapshotDate, cents: accountBalanceSnapshots.balanceCents })
    .from(accountBalanceSnapshots)
    .where(
      and(
        inArray(accountBalanceSnapshots.accountId, loans),
        gte(accountBalanceSnapshots.snapshotDate, addDays(today, -PAYDOWN_WINDOW_DAYS)),
        ne(accountBalanceSnapshots.source, "derived"),
      ),
    )
    .orderBy(asc(accountBalanceSnapshots.snapshotDate));
  const byAccount = new Map<string, { date: ISODate; cents: Cents }[]>();
  for (const s of snaps) byAccount.set(s.accountId, [...(byAccount.get(s.accountId) ?? []), { date: s.date, cents: s.cents }]);
  for (const [id, rows] of byAccount) {
    const first = rows[0];
    const last = rows.at(-1)!;
    const days = diffDays(last.date, first.date);
    if (days < PAYDOWN_MIN_DAYS) continue;
    // Balances are negative for debt: a rising balance is debt paid down.
    const fell = sumCents([last.cents, -first.cents]);
    const months = Math.round(days / 30.4);
    if (fell <= 0 || months < 2) continue;
    out.set(id, { kind: "paydown", monthlyCents: divideCents(fell, months), months });
  }
  return out;
}
