// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { and, gte, inArray, lte, min, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { addMonths, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { budgetAllocations, transactions, type BudgetMode, type CategoryGroupKind } from "@/lib/db/schema";
import type { SplitShares } from "@/lib/db/schema/types";
import {
  availableAmount,
  computeSafeToSpend,
  monthPaceBps,
  rolloverCarryIn,
  rowPaceStatus,
  trailingAverage,
  usageFromActivity,
  type PaceStatus,
  type SafeToSpend,
} from "@/lib/finance/budget";
import { budgetYear, yearMonths, type BudgetYear, type MonthOutside } from "@/lib/finance/budget-year";
import { cashFlowAccounts } from "@/lib/finance/cash-flow";
import { allocateCents, sumCents, toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { getHouseholdMembers } from "./household";
import {
  categoryInBudgetScope,
  flowsByMonthCategory,
  getCategoryIndex,
  lineItemsSql,
  type CategoryMeta,
  type MonthCategoryFlow,
} from "./reports";

export interface BudgetRow {
  categoryId: string;
  name: string;
  icon: string | null;
  color: string | null;
  kind: CategoryGroupKind;
  scope: "family" | "personal";
  mode: BudgetMode;
  budgeted: Cents;
  /** Signed net of the month's line items. */
  activity: Cents;
  /** Spent (expenses) or received (income), positive. */
  used: Cents;
  carryIn: Cents;
  available: Cents;
  avg3: Cents;
  pace: PaceStatus;
}

export interface BudgetGroup {
  id: string;
  name: string;
  kind: CategoryGroupKind;
  scope: "family" | "personal";
  rows: BudgetRow[];
  budgeted: Cents;
  used: Cents;
  available: Cents;
}

export interface BudgetMonthData {
  month: ISOMonth;
  scope: Scope;
  paceBps: number;
  isCurrentMonth: boolean;
  groups: BudgetGroup[];
  totals: {
    incomeBudgeted: Cents;
    incomeReceived: Cents;
    expenseBudgeted: Cents;
    expenseSpent: Cents;
    /** Expected income − all expense/savings targets. */
    leftToBudget: Cents;
  };
  unbudgeted: {
    uncategorizedOutflow: Cents;
    uncategorizedInflow: Cents;
    /** Spending in categories outside this budget's scope (other members' personal ones, or yours in Family view). */
    outOfScopeOutflow: Cents;
  };
  safeToSpend: SafeToSpend;
  hasAnyBudget: boolean;
}

/** Budget grid + Safe-to-Spend for one month in the caller's scope. */
export async function getBudgetMonth(auth: AuthContext, scope: Scope, month: ISOMonth, today: ISODate): Promise<BudgetMonthData> {
  const [accounts, index] = await Promise.all([listAccessibleAccounts(auth, scope), getCategoryIndex(auth)]);
  const accountIds = accounts.map((a) => a.id);
  const inScope = [...index.values()].filter((c) => categoryInBudgetScope(c, scope));
  const inScopeIds = inScope.map((c) => c.id);

  const allocations = inScopeIds.length
    ? await db
        .select({ categoryId: budgetAllocations.categoryId, month: budgetAllocations.month, cents: budgetAllocations.budgetedCents })
        .from(budgetAllocations)
        .where(and(inArray(budgetAllocations.categoryId, inScopeIds), lte(budgetAllocations.month, monthStart(month))))
    : [];
  const budgetByCatMonth = new Map<string, Map<ISOMonth, Cents>>();
  const current = today.slice(0, 7);
  let earliest: ISOMonth = addMonths(month > current ? current : month, -3);
  for (const a of allocations) {
    const m = a.month.slice(0, 7);
    if (m < earliest && index.get(a.categoryId)?.budgetMode === "rollover_envelope") earliest = m;
    const per = budgetByCatMonth.get(a.categoryId) ?? new Map<ISOMonth, Cents>();
    per.set(m, a.cents);
    budgetByCatMonth.set(a.categoryId, per);
  }

  // Where the average's months start: the accounts it counts, not a 401(k) with years of statements behind it.
  const counted = cashFlowAccounts(accounts).map((a) => a.id);
  const [flows, [first]] = await Promise.all([
    flowsByMonthCategory(accountIds, monthStart(earliest), monthEnd(month)),
    counted.length
      ? db.select({ day: min(transactions.date) }).from(transactions).where(inArray(transactions.accountId, counted))
      : Promise.resolve([{ day: null }]),
  ]);
  const netByCatMonth = new Map<string, Map<ISOMonth, Cents>>();
  for (const f of flows) {
    if (!f.categoryId) continue;
    const per = netByCatMonth.get(f.categoryId) ?? new Map<ISOMonth, Cents>();
    per.set(f.month, f.net);
    netByCatMonth.set(f.categoryId, per);
  }

  const paceBps = monthPaceBps(month, today);
  const groupsById = new Map<string, BudgetGroup>();
  for (const c of inScope) {
    const budgets = budgetByCatMonth.get(c.id) ?? new Map<ISOMonth, Cents>();
    const nets = netByCatMonth.get(c.id) ?? new Map<ISOMonth, Cents>();
    const budgeted = budgets.get(month) ?? 0;
    const activity = nets.get(month) ?? 0;
    if (c.isHidden && budgeted === 0 && activity === 0) continue;
    const kind = c.groupKind;
    const used = usageFromActivity(kind, activity);
    const usedByMonth = new Map<ISOMonth, Cents>();
    for (const [m, net] of nets) usedByMonth.set(m, usageFromActivity(kind, net));
    let carryIn = 0;
    if (c.budgetMode === "rollover_envelope" && kind !== "income") {
      const months = new Set<ISOMonth>([...budgets.keys(), ...nets.keys()]);
      carryIn = rolloverCarryIn(
        [...months].map((m) => ({ month: m, budgeted: budgets.get(m) ?? 0, used: usedByMonth.get(m) ?? 0 })),
        month,
      );
    }
    const available = availableAmount(c.budgetMode, kind, carryIn, budgeted, used);
    const allowance = (c.budgetMode === "rollover_envelope" ? carryIn : 0) + budgeted;
    const row: BudgetRow = {
      categoryId: c.id,
      name: c.name,
      icon: c.icon,
      color: c.color,
      kind,
      scope: c.scope,
      mode: c.budgetMode,
      budgeted,
      activity,
      used,
      carryIn,
      available,
      avg3: trailingAverage(usedByMonth, month, first?.day ?? null, current),
      pace: rowPaceStatus(kind, used, allowance, paceBps),
    };
    const g = groupsById.get(c.groupId) ?? {
      id: c.groupId,
      name: c.groupName,
      kind,
      scope: c.scope,
      rows: [],
      budgeted: 0,
      used: 0,
      available: 0,
    };
    g.rows.push(row);
    groupsById.set(c.groupId, g);
  }
  const groupOrder = new Map(inScope.map((c) => [c.groupId, c.groupSort]));
  const groups = [...groupsById.values()].sort((a, b) => (groupOrder.get(a.id) ?? 0) - (groupOrder.get(b.id) ?? 0));
  for (const g of groups) {
    g.budgeted = sumCents(g.rows.map((r) => r.budgeted));
    g.used = sumCents(g.rows.map((r) => r.used));
    g.available = sumCents(g.rows.map((r) => r.available));
  }

  const monthFlows = flows.filter((f) => f.month === month);
  const unbudgeted = unbudgetedFlows(monthFlows, index, scope);
  const allRows = groups.flatMap((g) => g.rows);
  const income = allRows.filter((r) => r.kind === "income");
  const expense = allRows.filter((r) => r.kind !== "income");
  const incomeBudgeted = sumCents(income.map((r) => r.budgeted));
  const expenseBudgeted = sumCents(expense.map((r) => r.budgeted));

  return {
    month,
    scope,
    paceBps,
    isCurrentMonth: month === today.slice(0, 7),
    groups,
    totals: {
      incomeBudgeted,
      incomeReceived: sumCents(income.map((r) => r.used)),
      expenseBudgeted,
      expenseSpent: sumCents(expense.map((r) => r.used)),
      leftToBudget: incomeBudgeted - expenseBudgeted,
    },
    unbudgeted,
    safeToSpend: computeSafeToSpend(
      allRows.map((r) => ({ kind: r.kind, budgeted: r.budgeted, used: r.used })),
      unbudgeted.uncategorizedOutflow + unbudgeted.outOfScopeOutflow,
      month,
      today,
    ),
    hasAnyBudget: allocations.length > 0,
  };
}

/**
 * Budget → Year: the twelve months of `month`'s year in the caller's scope, each cell what `getBudgetMonth` shows for
 * that category and month (the books check holds them equal); year to date runs through `month`.
 */
export async function getBudgetYear(auth: AuthContext, scope: Scope, month: ISOMonth): Promise<BudgetYear & { year: number }> {
  const months = yearMonths(month);
  const [accounts, index] = await Promise.all([listAccessibleAccounts(auth, scope), getCategoryIndex(auth)]);
  const accountIds = accounts.map((a) => a.id);
  const inScope = [...index.values()].filter((c) => categoryInBudgetScope(c, scope));
  const inScopeIds = inScope.map((c) => c.id);
  const from = monthStart(months[0]);
  const to = monthEnd(months[11]);

  const [allocations, flows] = await Promise.all([
    inScopeIds.length
      ? db
          .select({ categoryId: budgetAllocations.categoryId, month: budgetAllocations.month, cents: budgetAllocations.budgetedCents })
          .from(budgetAllocations)
          .where(and(inArray(budgetAllocations.categoryId, inScopeIds), gte(budgetAllocations.month, from), lte(budgetAllocations.month, to)))
      : Promise.resolve([]),
    flowsByMonthCategory(accountIds, from, to),
  ]);
  const budgets = new Map<string, Map<ISOMonth, Cents>>();
  for (const a of allocations) {
    const per = budgets.get(a.categoryId) ?? new Map<ISOMonth, Cents>();
    per.set(a.month.slice(0, 7), a.cents);
    budgets.set(a.categoryId, per);
  }
  const nets = new Map<string, Map<ISOMonth, Cents>>();
  const flowsByMonth = new Map<ISOMonth, MonthCategoryFlow[]>();
  for (const f of flows) {
    flowsByMonth.set(f.month, [...(flowsByMonth.get(f.month) ?? []), f]);
    if (!f.categoryId) continue;
    const per = nets.get(f.categoryId) ?? new Map<ISOMonth, Cents>();
    per.set(f.month, f.net);
    nets.set(f.categoryId, per);
  }
  const outside = new Map<ISOMonth, MonthOutside>(months.map((m) => [m, unbudgetedFlows(flowsByMonth.get(m) ?? [], index, scope)]));
  const year = budgetYear({
    months,
    ytdThrough: month,
    categories: inScope.map((c) => ({
      id: c.id,
      name: c.name,
      groupId: c.groupId,
      groupName: c.groupName,
      groupSort: c.groupSort,
      kind: c.groupKind,
      isHidden: c.isHidden,
    })),
    budgets,
    nets,
    outside,
  });
  return { ...year, year: Number(months[0].slice(0, 4)) };
}

function unbudgetedFlows(monthFlows: MonthCategoryFlow[], index: Map<string, CategoryMeta>, scope: Scope) {
  let uncategorizedOutflow = 0;
  let uncategorizedInflow = 0;
  let outOfScopeOutflow = 0;
  for (const f of monthFlows) {
    if (!f.categoryId) {
      uncategorizedOutflow -= f.outflow;
      uncategorizedInflow += f.inflow;
      continue;
    }
    const c = index.get(f.categoryId);
    if (!c) continue;
    if (c.groupKind !== "income" && !categoryInBudgetScope(c, scope)) outOfScopeOutflow -= f.net;
  }
  return { uncategorizedOutflow, uncategorizedInflow, outOfScopeOutflow: Math.max(0, outOfScopeOutflow) };
}

// -------------------------------------------------------------------------------------------------
// Household Contribution & Split Summary
// -------------------------------------------------------------------------------------------------

export interface SplitMemberShare {
  userId: string;
  displayName: string;
  avatarColor: string | null;
  /** Share of shared spending this month, in cents. */
  fairShareCents: Cents;
  /** Effective share of the month's shared spending, in bps. */
  effectiveBps: number;
  /** Household default ratio, in bps. */
  defaultBps: number;
}

export interface SplitSummary {
  month: ISOMonth;
  sharedExpenseCents: Cents;
  expenseCount: number;
  customSplitCount: number;
  members: SplitMemberShare[];
  fundingIncomeCents: Cents;
  fundingTransfersCents: Cents;
  /** Money into shared accounts minus shared spending. */
  netSharedCents: Cents;
  /** Family-category costs the caller paid from their own personal accounts (only they see this). */
  personallyPaid: { totalCents: Cents; othersShareCents: Cents; count: number };
}

/**
 * How this month's shared spending divides between household members (per-transaction override,
 * else the household default, else equal). Only shared accounts — plus the caller's OWN personal
 * accounts for "costs you covered" — are read, so nobody's personal accounts leak into it.
 */
export async function getHouseholdSplitSummary(
  auth: AuthContext,
  month: ISOMonth,
  defaultSplit: SplitShares | null,
): Promise<SplitSummary> {
  const [accessible, index, members] = await Promise.all([
    listAccessibleAccounts(auth, "all"),
    getCategoryIndex(auth),
    getHouseholdMembers(auth),
  ]);
  // Money into a shared brokerage or retirement account isn't money for shared bills.
  const accounts = cashFlowAccounts(accessible);
  const active = members.filter((m) => m.isActive);
  const fallback: SplitShares = defaultSplit && Object.keys(defaultSplit).length ? defaultSplit : equalShares(active.map((m) => m.id));
  const sharedIds = accounts.filter((a) => a.visibility === "shared").map((a) => a.id);
  const myPersonalIds = accounts.filter((a) => a.visibility === "personal" && a.accessLevel === "owner").map((a) => a.id);
  const from = monthStart(month);
  const to = monthEnd(month);

  type Item = { category_id: string | null; amount_cents: string; household_split: SplitShares | null };
  const loadItems = (ids: string[]) =>
    ids.length
      ? db.execute<Item>(sql`select i.category_id, i.amount_cents::text as amount_cents, i.household_split from ${lineItemsSql(ids, from, to)} i`)
      : Promise.resolve([] as Item[]);
  // A card payment from joint checking, or money moved to the joint savings, was in the shared accounts already.
  const shared = sql.join(sharedIds.map((id) => sql`${id}::uuid`), sql`, `);
  const [sharedItems, personalItems, transfersIn] = await Promise.all([
    loadItems(sharedIds),
    loadItems(myPersonalIds),
    sharedIds.length
      ? db.execute<{ total: string }>(sql`
          select coalesce(sum(t.amount_cents), 0)::text as total from transactions t
          where t.account_id in (${shared}) and t.date between ${from}::date and ${to}::date and t.is_transfer and t.amount_cents > 0 and not t.is_excluded
            and not exists (select 1 from transactions p where p.id = t.transfer_pair_id and p.account_id in (${shared}))
        `)
      : Promise.resolve([{ total: "0" }]),
  ]);

  const fair = new Map<string, Cents>();
  let sharedExpense = 0;
  let expenseCount = 0;
  let customSplitCount = 0;
  let fundingIncome = 0;
  for (const it of sharedItems) {
    const amount = toCents(it.amount_cents);
    const kind = it.category_id ? index.get(it.category_id)?.groupKind ?? null : null;
    if (kind === "income" || (kind === null && amount > 0)) {
      fundingIncome += amount;
      continue;
    }
    const expense = -amount;
    sharedExpense += expense;
    expenseCount++;
    if (it.household_split && Object.keys(it.household_split).length) customSplitCount++;
    const shares = it.household_split && Object.keys(it.household_split).length ? it.household_split : fallback;
    const ids = Object.keys(shares);
    const parts = allocateCents(expense, ids.map((id) => shares[id]));
    ids.forEach((id, i) => fair.set(id, (fair.get(id) ?? 0) + parts[i]));
  }

  let personalTotal = 0;
  let othersShare = 0;
  let personalCount = 0;
  for (const it of personalItems) {
    const c = it.category_id ? index.get(it.category_id) : undefined;
    if (!c || c.scope !== "family" || c.groupKind === "income") continue;
    const expense = -toCents(it.amount_cents);
    const shares = it.household_split && Object.keys(it.household_split).length ? it.household_split : fallback;
    const ids = Object.keys(shares);
    const parts = allocateCents(expense, ids.map((id) => shares[id]));
    const mine = ids.reduce((s, id, i) => (id === auth.user.id ? s + parts[i] : s), 0);
    personalTotal += expense;
    othersShare += expense - mine;
    personalCount++;
  }

  const byId = new Map(members.map((m) => [m.id, m]));
  const memberIds = [...new Set([...active.map((m) => m.id), ...fair.keys()])];
  const fundingTransfers = toCents(transfersIn[0]?.total ?? "0");
  return {
    month,
    sharedExpenseCents: sharedExpense,
    expenseCount,
    customSplitCount,
    members: memberIds.map((id) => {
      const m = byId.get(id);
      const share = fair.get(id) ?? 0;
      return {
        userId: id,
        displayName: m?.displayName ?? "Former member",
        avatarColor: m?.avatarColor ?? null,
        fairShareCents: share,
        effectiveBps: sharedExpense !== 0 ? Math.round((share * 10000) / sharedExpense) : (fallback[id] ?? 0),
        defaultBps: fallback[id] ?? 0,
      };
    }),
    fundingIncomeCents: fundingIncome,
    fundingTransfersCents: fundingTransfers,
    netSharedCents: fundingIncome + fundingTransfers - sharedExpense,
    personallyPaid: { totalCents: personalTotal, othersShareCents: othersShare, count: personalCount },
  };
}

function equalShares(ids: string[]): SplitShares {
  if (!ids.length) return {};
  const parts = allocateCents(10000, ids.map(() => 1));
  return Object.fromEntries(ids.map((id, i) => [id, parts[i]]));
}
