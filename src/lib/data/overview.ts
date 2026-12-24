// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { addDays, addMonths, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { transactions, users } from "@/lib/db/schema";
import { classifyFlows, type FlowTotals, type SafeToSpend } from "@/lib/finance/budget";
import { cashFlowAccounts, countsInNetWorth } from "@/lib/finance/cash-flow";
import { normalizeOverviewLayout, type OverviewLayout } from "@/lib/finance/overview-layout";
import { sumCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { getBudgetMonth } from "./budget";
import { LIABILITY_CLASSES, flowsByMonthCategory, getCategoryIndex, netWorthSeries, type NetWorthPoint } from "./reports";
import { getCategoryCatalog, labelsFor, type CategoryOption } from "./transactions";

export interface NetWorthDelta {
  label: string;
  /** null when history doesn't reach back that far. */
  deltaCents: Cents | null;
  baseCents: Cents | null;
}

export interface CashFlowMonth extends FlowTotals {
  month: ISOMonth;
}

export interface SpendingSlice {
  key: string;
  label: string;
  cents: Cents;
  /** Category ids folded into this slice ("other" folds several). */
  categoryIds: string[];
  uncategorized?: boolean;
}

export interface ReviewItem {
  id: string;
  date: ISODate;
  payee: string;
  amountCents: Cents;
  accountName: string;
  categoryId: string | null;
  editable: boolean;
}

export interface OverviewData {
  scope: Scope;
  month: ISOMonth;
  today: ISODate;
  accountCount: number;
  netWorth: { current: Cents; assets: Cents; liabilities: Cents; deltas: NetWorthDelta[]; series: NetWorthPoint[] };
  cashFlow: CashFlowMonth[];
  /** `total` is the month's Expenses: its slices, and `givenBack` (0 or less), what refunds came to above a category's spending. */
  spending: { total: Cents; givenBack: Cents; slices: SpendingSlice[] };
  safeToSpend: SafeToSpend;
  hasBudget: boolean;
  review: { count: number; items: ReviewItem[] };
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
}

const TOP_SLICES = 5;
const REVIEW_ITEMS = 6;

function pointOnOrBefore(series: NetWorthPoint[], date: ISODate): NetWorthPoint | null {
  let found: NetWorthPoint | null = null;
  for (const p of series) {
    if (p.date > date) break;
    found = p;
  }
  return found;
}

/** The caller's own Overview layout (never anyone else's), made whole. */
export async function getOverviewLayout(auth: AuthContext): Promise<OverviewLayout> {
  const [row] = await db.select({ layout: users.overviewLayout }).from(users).where(eq(users.id, auth.user.id));
  return normalizeOverviewLayout(row?.layout);
}

export async function getOverviewData(auth: AuthContext, scope: Scope, month: ISOMonth, today: ISODate): Promise<OverviewData> {
  const accounts = await listAccessibleAccounts(auth, scope);
  const accountIds = accounts.map((a) => a.id);
  // The review queue holds only what can be budgeted (Transactions keeps the rest behind its switch).
  const reviewIds = cashFlowAccounts(accounts).map((a) => a.id);
  const counted = accounts.filter(countsInNetWorth);
  const liabilities = sumCents(counted.filter((a) => LIABILITY_CLASSES.has(a.accountClass)).map((a) => a.currentBalanceCents));
  const assets = sumCents(counted.filter((a) => !LIABILITY_CLASSES.has(a.accountClass)).map((a) => a.currentBalanceCents));
  const current = sumCents([assets, liabilities]);

  const firstMonth = addMonths(month, -11);
  const [series, flows, index, budget, catalog, reviewCount, reviewRows] = await Promise.all([
    netWorthSeries(accounts, today),
    flowsByMonthCategory(accountIds, monthStart(firstMonth), monthEnd(month)),
    getCategoryIndex(auth),
    getBudgetMonth(auth, scope, month, today),
    getCategoryCatalog(auth),
    reviewIds.length
      ? db
          .select({ n: count() })
          .from(transactions)
          .where(and(inArray(transactions.accountId, reviewIds), eq(transactions.needsReview, true), eq(transactions.isExcluded, false)))
      : Promise.resolve([{ n: 0 }]),
    reviewIds.length
      ? db
          .select({
            id: transactions.id,
            date: transactions.date,
            payee: transactions.payee,
            amountCents: transactions.amountCents,
            accountId: transactions.accountId,
            categoryId: transactions.categoryId,
            isSplit: transactions.isSplit,
          })
          .from(transactions)
          .where(and(inArray(transactions.accountId, reviewIds), eq(transactions.needsReview, true), eq(transactions.isExcluded, false)))
          .orderBy(desc(transactions.date), desc(transactions.createdAt), asc(transactions.id))
          .limit(REVIEW_ITEMS)
      : Promise.resolve([]),
  ]);

  const deltaFor = (label: string, date: ISODate): NetWorthDelta => {
    const base = series.length && series[0].date <= date ? pointOnOrBefore(series, date) : null;
    return { label, baseCents: base?.netWorth ?? null, deltaCents: base ? current - base.netWorth : null };
  };
  const deltas = [
    deltaFor("1M", addDays(today, -30)),
    deltaFor("YTD", addDays(`${today.slice(0, 4)}-01-01`, -1)),
    deltaFor("1Y", addDays(today, -365)),
  ];

  const kindOf = (categoryId: string | null) => (categoryId ? (index.get(categoryId)?.groupKind ?? null) : null);
  const cashFlow: CashFlowMonth[] = [];
  for (let i = 0; i < 12; i++) {
    const m = addMonths(firstMonth, i);
    const items = flows.filter((f) => f.month === m).map((f) => ({ kind: kindOf(f.categoryId), inflow: f.inflow, outflow: f.outflow }));
    cashFlow.push({ month: m, ...classifyFlows(items) });
  }

  // Spending by category for the selected month: fixed + variable + uncategorized outflows.
  // Categories whose refunds beat their spending can't be drawn; the total counts them, as Expenses does.
  let givenBack = 0;
  const byKey = new Map<string, SpendingSlice>();
  for (const f of flows) {
    if (f.month !== month) continue;
    const kind = kindOf(f.categoryId);
    if (kind === "income" || kind === "savings") continue;
    const spent = kind === null ? -f.outflow : -f.net;
    if (spent <= 0) {
      givenBack += spent;
      continue;
    }
    const meta = f.categoryId ? index.get(f.categoryId) : undefined;
    // Other members' personal categories are pooled under one masked label per member.
    const key = !f.categoryId ? "uncategorized" : meta && !meta.mine ? `masked:${meta.ownerUserId}` : f.categoryId;
    const slice = byKey.get(key) ?? {
      key,
      label: !f.categoryId ? "Uncategorized" : (meta?.label ?? "Unknown"),
      cents: 0,
      categoryIds: [],
      uncategorized: !f.categoryId || undefined,
    };
    slice.cents += spent;
    if (f.categoryId) slice.categoryIds.push(f.categoryId);
    byKey.set(key, slice);
  }
  const ranked = [...byKey.values()].sort((a, b) => b.cents - a.cents);
  const slices = ranked.slice(0, TOP_SLICES);
  const rest = ranked.slice(TOP_SLICES);
  if (rest.length === 1) slices.push(rest[0]);
  else if (rest.length > 1) {
    slices.push({
      key: "other",
      label: `Other (${rest.length})`,
      cents: sumCents(rest.map((r) => r.cents)),
      categoryIds: rest.flatMap((r) => r.categoryIds),
    });
  }

  const byAccount = new Map(accounts.map((a) => [a.id, a]));
  return {
    scope,
    month,
    today,
    accountCount: accounts.length,
    netWorth: { current, assets, liabilities, deltas, series },
    cashFlow,
    spending: { total: sumCents(ranked.map((r) => r.cents)) + givenBack, givenBack, slices },
    safeToSpend: budget.safeToSpend,
    hasBudget: budget.hasAnyBudget,
    review: {
      count: Number(reviewCount[0]?.n ?? 0),
      items: reviewRows.map((r) => {
        const a = byAccount.get(r.accountId);
        return {
          id: r.id,
          date: r.date,
          payee: r.payee,
          amountCents: r.amountCents,
          accountName: a ? a.customName || a.name : "Account",
          categoryId: r.categoryId,
          editable: !r.isSplit && (a?.accessLevel === "owner" || a?.accessLevel === "editor"),
        };
      }),
    },
    categoryOptions: catalog.categoryOptions,
    categoryLabels: labelsFor(catalog, reviewRows.map((r) => r.categoryId)),
  };
}
