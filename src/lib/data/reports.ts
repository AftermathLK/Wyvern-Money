// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { categoryNameVisible } from "@/lib/finance/visibility-rules";
import { cache } from "react";
import type { AccessibleAccount, AuthContext } from "@/lib/auth/access";
import { addDays, diffDays, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import {
  accountBalanceSnapshots,
  categories,
  categoryGroups,
  users,
  type AccountClass,
  type BudgetMode,
  type CategoryGroupKind,
  type TaxLine,
} from "@/lib/db/schema";
import { CASH_FLOW_OFF_CLASSES, countsInNetWorth } from "@/lib/finance/cash-flow";
import { sumCents, toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

/**
 * Shared reporting primitives. Every function takes account ids that the caller already resolved
 * through the DAL (`listAccessibleAccounts`), so isolation stays enforced in one place.
 *
 * "Line items" are what reports count: un-split transactions plus the children of split ones,
 * never transfers or excluded rows, and only on accounts that count in cash flow (`finance/cash-flow.ts`:
 * investment and retirement accounts are left out unless their owner turns them in).
 */

export const LIABILITY_CLASSES: ReadonlySet<AccountClass> = new Set(["credit_card", "loan", "other_liability"]);

function idList(ids: string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

/** SQL: does the account aliased `alias` count in cash flow? The same rule as `countsInCashFlow`. */
export function cashFlowAccountSql(alias = "a"): SQL {
  const a = sql.raw(alias);
  const off = sql.join(
    [...CASH_FLOW_OFF_CLASSES].map((c) => sql`${c}`),
    sql`, `,
  );
  return sql`(coalesce(${a}.count_in_cash_flow, ${a}.account_class::text not in (${off}))
    and ${a}.currency = (select h.base_currency from households h where h.id = ${a}.household_id))`;
}

/**
 * SQL fragment: line items (transaction_id, date, account_id, category_id, amount_cents, household_split,
 * payee, merchant_key, tags) for accounts in a date range. A split child carries its parent's payee, merchant and tags.
 * Accounts that don't count in cash flow give none, whatever the caller passes.
 */
export function lineItemsSql(accountIds: string[], from: ISODate, to: ISODate): SQL {
  const ids = idList(accountIds);
  const flow = cashFlowAccountSql("a");
  return sql`(
    select t.id as transaction_id, t.date, t.account_id, t.category_id, t.amount_cents, t.household_split,
      t.payee, t.merchant_key, t.tags
    from transactions t join accounts a on a.id = t.account_id
    where t.account_id in (${ids}) and t.date between ${from}::date and ${to}::date
      and not t.is_transfer and not t.is_excluded and not t.is_split and ${flow}
    union all
    select t.id as transaction_id, t.date, t.account_id, s.category_id, s.amount_cents,
      coalesce(s.household_split, t.household_split) as household_split, t.payee, t.merchant_key, t.tags
    from transaction_splits s join transactions t on t.id = s.transaction_id join accounts a on a.id = t.account_id
    where t.account_id in (${ids}) and t.date between ${from}::date and ${to}::date
      and not t.is_transfer and not t.is_excluded and t.is_split and ${flow}
  )`;
}

export interface MonthCategoryFlow {
  month: ISOMonth;
  categoryId: string | null;
  inflow: Cents;
  outflow: Cents;
  net: Cents;
}

/** Inflow / outflow per (month, category) for the given accounts. */
export async function flowsByMonthCategory(accountIds: string[], from: ISODate, to: ISODate): Promise<MonthCategoryFlow[]> {
  if (!accountIds.length) return [];
  const rows = await db.execute<{ month: string; category_id: string | null; inflow: string; outflow: string; net: string }>(sql`
    select to_char(i.date, 'YYYY-MM') as month, i.category_id,
      coalesce(sum(case when i.amount_cents > 0 then i.amount_cents else 0 end), 0)::text as inflow,
      coalesce(sum(case when i.amount_cents < 0 then i.amount_cents else 0 end), 0)::text as outflow,
      coalesce(sum(i.amount_cents), 0)::text as net
    from ${lineItemsSql(accountIds, from, to)} i
    group by 1, 2
  `);
  return rows.map((r) => ({
    month: r.month,
    categoryId: r.category_id,
    inflow: toCents(r.inflow),
    outflow: toCents(r.outflow),
    net: toCents(r.net),
  }));
}

/** Inflow / outflow per category over an arbitrary date range (digests). */
export async function flowsByCategory(accountIds: string[], from: ISODate, to: ISODate): Promise<Omit<MonthCategoryFlow, "month">[]> {
  if (!accountIds.length) return [];
  const rows = await db.execute<{ category_id: string | null; inflow: string; outflow: string; net: string }>(sql`
    select i.category_id,
      coalesce(sum(case when i.amount_cents > 0 then i.amount_cents else 0 end), 0)::text as inflow,
      coalesce(sum(case when i.amount_cents < 0 then i.amount_cents else 0 end), 0)::text as outflow,
      coalesce(sum(i.amount_cents), 0)::text as net
    from ${lineItemsSql(accountIds, from, to)} i
    group by 1
  `);
  return rows.map((r) => ({ categoryId: r.category_id, inflow: toCents(r.inflow), outflow: toCents(r.outflow), net: toCents(r.net) }));
}

// -------------------------------------------------------------------------------------------------
// Category index
// -------------------------------------------------------------------------------------------------

export interface CategoryMeta {
  id: string;
  /** Display label; other members' personal categories are masked as "<Name>'s personal". */
  label: string;
  name: string;
  groupId: string;
  groupName: string;
  groupKind: CategoryGroupKind;
  groupSort: number;
  sort: number;
  scope: "family" | "personal";
  ownerUserId: string | null;
  /** Family category, or the caller's own personal category. */
  mine: boolean;
  budgetMode: BudgetMode;
  isHidden: boolean;
  icon: string | null;
  color: string | null;
  /** Its line in the tax summary; null for other members' personal categories. */
  taxLine: TaxLine | null;
}

/** Every category of the household with its group kind (memoized per request). */
export const getCategoryIndex = cache(async (auth: AuthContext): Promise<Map<string, CategoryMeta>> => {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      scope: categories.scope,
      ownerUserId: categories.ownerUserId,
      budgetMode: categories.budgetMode,
      isHidden: categories.isHidden,
      icon: categories.icon,
      color: categories.color,
      taxLine: categories.taxLine,
      sort: categories.sortOrder,
      groupId: categoryGroups.id,
      groupName: categoryGroups.name,
      groupKind: categoryGroups.kind,
      groupSort: categoryGroups.sortOrder,
      ownerName: users.displayName,
    })
    .from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .leftJoin(users, eq(users.id, categories.ownerUserId))
    .where(eq(categories.householdId, auth.user.householdId))
    .orderBy(asc(categoryGroups.sortOrder), asc(categories.sortOrder), asc(categories.name));
  const map = new Map<string, CategoryMeta>();
  for (const r of rows) {
    // A shared-only AI token reads no personal data, the caller's own personal category names included.
    const mine = categoryNameVisible(r, { userId: auth.user.id, sharedOnly: auth.sharedOnly });
    map.set(r.id, {
      id: r.id,
      label: mine ? r.name : `${r.ownerName ?? "Someone"}'s personal`,
      name: mine ? r.name : `${r.ownerName ?? "Someone"}'s personal`,
      groupId: r.groupId,
      groupName: mine ? r.groupName : "Other members",
      groupKind: r.groupKind,
      groupSort: r.groupSort,
      sort: r.sort,
      scope: r.scope,
      ownerUserId: r.ownerUserId,
      mine,
      budgetMode: r.budgetMode,
      isHidden: r.isHidden,
      icon: mine ? r.icon : null,
      color: mine ? r.color : null,
      taxLine: mine ? r.taxLine : null,
    });
  }
  return map;
});

/** Which categories a budget in this scope covers: family ones and/or the caller's personal ones. */
export function categoryInBudgetScope(c: CategoryMeta, scope: Scope): boolean {
  if (!c.mine) return false;
  if (scope === "family") return c.scope === "family";
  if (scope === "personal") return c.scope === "personal";
  return true;
}

// -------------------------------------------------------------------------------------------------
// Net worth history
// -------------------------------------------------------------------------------------------------

export interface NetWorthPoint {
  date: ISODate;
  netWorth: Cents;
  assets: Cents;
  liabilities: Cents;
  /** Accounts with no balance this far back, counted at their earliest known balance. */
  estimated: number;
}

/**
 * Daily net worth for the given accounts from balance snapshots, carrying each account's last
 * snapshot forward. Before an account's first snapshot it counts at that first balance (so an
 * account linked recently doesn't show up as a jump in net worth); `estimated` says how many do.
 * The last point uses current balances so it always equals the hero figure.
 * Spans longer than ~13 months keep one point per week before the most recent year.
 */
export async function netWorthSeries(accounts: AccessibleAccount[], today: ISODate): Promise<NetWorthPoint[]> {
  const included = accounts.filter(countsInNetWorth);
  if (!included.length) return [];
  const liability = new Map(included.map((a) => [a.id, LIABILITY_CLASSES.has(a.accountClass)]));
  const snaps = await db
    .select({
      accountId: accountBalanceSnapshots.accountId,
      date: accountBalanceSnapshots.snapshotDate,
      balance: accountBalanceSnapshots.balanceCents,
    })
    .from(accountBalanceSnapshots)
    .where(inArray(accountBalanceSnapshots.accountId, included.map((a) => a.id)))
    .orderBy(asc(accountBalanceSnapshots.snapshotDate));

  const first = snaps[0]?.date ?? today;
  const byDate = new Map<ISODate, { accountId: string; balance: Cents }[]>();
  for (const s of snaps) {
    const list = byDate.get(s.date) ?? [];
    list.push({ accountId: s.accountId, balance: s.balance });
    byDate.set(s.date, list);
  }
  // Every account starts at its earliest known balance (its current one if it has no history).
  const latest = new Map<string, Cents>();
  for (const s of snaps) if (!latest.has(s.accountId)) latest.set(s.accountId, s.balance);
  for (const a of included) if (!latest.has(a.id)) latest.set(a.id, a.currentBalanceCents);
  const seen = new Set<string>();
  const points: NetWorthPoint[] = [];
  const span = Math.max(0, diffDays(today, first));
  for (let i = 0; i <= span; i++) {
    const d = addDays(first, i);
    for (const s of byDate.get(d) ?? []) {
      latest.set(s.accountId, s.balance);
      seen.add(s.accountId);
    }
    if (d === today) {
      for (const a of included) {
        latest.set(a.id, a.currentBalanceCents);
        seen.add(a.id);
      }
    }
    const positiveSide: Cents[] = [];
    const debtSide: Cents[] = [];
    for (const [id, bal] of latest) (liability.get(id) ? debtSide : positiveSide).push(bal);
    const assets = sumCents(positiveSide);
    const liabilities = sumCents(debtSide);
    points.push({ date: d, netWorth: sumCents([assets, liabilities]), assets, liabilities, estimated: included.length - seen.size });
  }
  if (points.length <= 400) return points;
  const cutoff = addDays(today, -365);
  return points.filter((p, idx) => p.date >= cutoff || idx === 0 || (points.length - 1 - idx) % 7 === 0);
}
