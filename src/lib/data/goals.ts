import { and, asc, eq, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { accountBalanceSnapshots, accounts, budgetAllocations, goalAccounts, goals, type BudgetMode, type CategoryGroupKind, type GoalTracking } from "@/lib/db/schema";
import { goalLumps, type GoalLump, type PlannedBonus } from "@/lib/finance/bonuses";
import { usageFromActivity, type MonthAmounts } from "@/lib/finance/budget";
import {
  envelopePoints,
  GOAL_ACCOUNT_CLASSES,
  monthRange,
  summarizeGoal,
  type GoalPoint,
  type GoalSummary,
} from "@/lib/finance/goals";
import { sumCents, toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { flowsByMonthCategory, getCategoryIndex, type CategoryMeta } from "./reports";

/** Month ends a goal's history covers: the last 12 and this month (today). */
export const GOAL_HISTORY_MONTHS = 13;

/** Family goals and the caller's own personal ones: another member's personal goal is never read. */
export function goalVisibleWhere(auth: AuthContext): SQL {
  return and(eq(goals.householdId, auth.user.householdId), or(eq(goals.scope, "family"), eq(goals.ownerUserId, auth.user.id)))!;
}

export interface GoalAccountRef {
  id: string;
  name: string;
  institution: string | null;
  mask: string | null;
}

export interface GoalCategoryRef {
  id: string;
  label: string;
  groupKind: CategoryGroupKind;
  budgetMode: BudgetMode;
  /** No budget amount yet: nothing builds up until one is set. */
  unbudgeted: boolean;
}

export interface GoalView {
  id: string;
  name: string;
  scope: "family" | "personal";
  tracking: GoalTracking;
  targetCents: Cents;
  /** Stored target month (YYYY-MM); the summary has the one in effect. */
  targetMonth: ISOMonth | null;
  repeatMonths: number | null;
  monthlyCents: Cents | null;
  countFrom: ISODate | null;
  manualCents: Cents | null;
  /** Linked accounts the viewer can see (others are left out of the figures). */
  accounts: GoalAccountRef[];
  category: GoalCategoryRef | null;
  currentCents: Cents;
  points: GoalPoint[];
  /** The next few amounts the viewer's own planned bonuses put toward it (all of them count in the summary; no one else sees them). */
  planned: GoalLump[];
  summary: GoalSummary;
  archived: boolean;
}

export interface GoalAccountChoice extends GoalAccountRef {
  accountClass: string;
  /** Shared with the household: the only kind a family goal may follow. */
  shared: boolean;
  balanceCents: Cents;
  currency: string;
}

export interface GoalCategoryChoice {
  id: string;
  label: string;
  groupName: string;
  groupKind: CategoryGroupKind;
  scope: "family" | "personal";
  budgetMode: BudgetMode;
}

export interface GoalsPageData {
  today: ISODate;
  thisMonth: ISOMonth;
  goals: GoalView[];
  accountChoices: GoalAccountChoice[];
  categoryChoices: GoalCategoryChoice[];
}

type GoalRow = typeof goals.$inferSelect;

const inScope = (g: GoalRow, scope: Scope) => scope === "all" || g.scope === scope;
const toMonth = (d: string | null) => (d ? d.slice(0, 7) : null);
const accountRef = (a: AccessibleAccount): GoalAccountRef => ({ id: a.id, name: a.customName || a.name, institution: a.institutionName, mask: a.mask });

/**
 * The goals page: the caller's goals in the scope with their progress, plus what the goal form may
 * link. Balances and category activity come only from accounts the caller can see; `bonuses` are the
 * caller's own planned ones.
 */
export async function getGoalsPageData(auth: AuthContext, scope: Scope, today: ISODate, bonuses: readonly PlannedBonus[] = []): Promise<GoalsPageData> {
  const thisMonth = today.slice(0, 7);
  const [rows, visible, index] = await Promise.all([
    db.select().from(goals).where(goalVisibleWhere(auth)).orderBy(asc(goals.sortOrder), asc(goals.createdAt)),
    listAccessibleAccounts(auth, "all"),
    getCategoryIndex(auth),
  ]);
  const list = rows.filter((g) => inScope(g, scope));
  const goalsOut = await buildGoalViews(list, visible, index, today, bonuses);

  const accountChoices: GoalAccountChoice[] = visible
    .filter((a) => GOAL_ACCOUNT_CLASSES.has(a.accountClass) && !a.isHidden && !a.foreign)
    .map((a) => ({ ...accountRef(a), accountClass: a.accountClass, shared: a.visibility === "shared", balanceCents: a.currentBalanceCents, currency: a.currency }));
  const categoryChoices: GoalCategoryChoice[] = [...index.values()]
    .filter((c) => c.mine && !c.isHidden && c.groupKind !== "income")
    .map((c) => ({ id: c.id, label: c.label, groupName: c.groupName, groupKind: c.groupKind, scope: c.scope, budgetMode: c.budgetMode }));

  return { today, thisMonth, goals: goalsOut, accountChoices, categoryChoices };
}

/** A yearly bonus goes on for good: the page needs only the next ones. */
const LUMPS_SHOWN = 2;

async function buildGoalViews(
  list: GoalRow[],
  visible: AccessibleAccount[],
  index: Map<string, CategoryMeta>,
  today: ISODate,
  bonuses: readonly PlannedBonus[],
): Promise<GoalView[]> {
  if (!list.length) return [];
  const thisMonth = today.slice(0, 7);
  const range = monthRange(thisMonth, GOAL_HISTORY_MONTHS);
  const byId = new Map(visible.map((a) => [a.id, a]));

  // Linked accounts, a merged feed read as the account it was merged into; only ones the caller sees.
  const links = await db
    .select({ goalId: goalAccounts.goalId, accountId: goalAccounts.accountId, mergedIntoId: accounts.mergedIntoId })
    .from(goalAccounts)
    .innerJoin(accounts, eq(accounts.id, goalAccounts.accountId))
    .where(inArray(goalAccounts.goalId, list.map((g) => g.id)));
  const linked = new Map<string, AccessibleAccount[]>();
  for (const l of links) {
    const a = byId.get(l.mergedIntoId ?? l.accountId);
    if (!a || a.foreign) continue; // a target is in the household's currency
    const have = linked.get(l.goalId) ?? [];
    if (!have.some((x) => x.id === a.id)) linked.set(l.goalId, [...have, a]);
  }

  const balances = await balanceHistory(
    [...new Set([...linked.values()].flat().map((a) => a.id))],
    monthStart(range[0]),
    list.filter((g) => g.tracking === "accounts" && g.countFrom).map((g) => g.countFrom!),
  );
  const { points: categoryPoints, budgeted } = await categoryHistory(list, visible, index, today, range);

  return list.map((g): GoalView => {
    const accs = g.tracking === "accounts" ? (linked.get(g.id) ?? []) : [];
    const cat = g.tracking === "category" && g.categoryId ? index.get(g.categoryId) : undefined;
    const category = cat?.mine ? cat : undefined;
    let currentCents = 0;
    let points: GoalPoint[] = [];
    if (g.tracking === "accounts") {
      // Before an account's history starts it counts at its earliest known balance (as in the net-worth
      // series), so linking a newer account doesn't read as money added the month its history begins.
      const atOrFirst = (a: AccessibleAccount, day: ISODate) => balances.at(a.id, day) ?? balances.first(a.id) ?? a.currentBalanceCents;
      const baseline = g.countFrom ? sumCents(accs.map((a) => atOrFirst(a, g.countFrom!))) : 0;
      currentCents = sumCents(accs.map((a) => a.currentBalanceCents)) - baseline;
      points = range.map((m) => {
        if (m === thisMonth) return { month: m, cents: currentCents };
        const end = monthEnd(m);
        if (g.countFrom && end < g.countFrom) return { month: m, cents: null };
        // A month counts once at least one of the accounts has a balance by its end.
        if (!accs.some((a) => balances.at(a.id, end) != null)) return { month: m, cents: null };
        return { month: m, cents: sumCents(accs.map((a) => atOrFirst(a, end))) - baseline };
      });
    } else if (g.tracking === "category" && category) {
      points = categoryPoints.get(g.id) ?? [];
      currentCents = points.at(-1)?.cents ?? 0;
    } else if (g.tracking === "manual") {
      currentCents = g.manualCents ?? 0;
      points = [{ month: thisMonth, cents: currentCents }];
    }
    const targetMonth = toMonth(g.targetMonth);
    const planned = goalLumps(bonuses, g.id, thisMonth);
    return {
      id: g.id,
      name: g.name,
      scope: g.scope,
      tracking: g.tracking,
      targetCents: g.targetCents,
      targetMonth,
      repeatMonths: g.repeatMonths,
      monthlyCents: g.monthlyCents,
      countFrom: g.countFrom,
      manualCents: g.manualCents,
      accounts: accs.map(accountRef),
      category: category
        ? {
            id: category.id,
            label: category.label,
            groupKind: category.groupKind,
            budgetMode: category.budgetMode,
            unbudgeted: !budgeted.has(category.id),
          }
        : null,
      currentCents,
      points,
      planned: planned.slice(0, LUMPS_SHOWN),
      summary: summarizeGoal(
        { targetCents: g.targetCents, currentCents, targetMonth, repeatMonths: g.repeatMonths, monthlyCents: g.monthlyCents, points, planned },
        thisMonth,
      ),
      archived: g.archivedAt != null,
    };
  });
}

/** Real or derived balances per account, answering "the balance at the end of a day". */
async function balanceHistory(ids: string[], from: ISODate, extraDays: ISODate[]) {
  const series = new Map<string, { date: ISODate; cents: Cents }[]>();
  if (ids.length) {
    const earliest = [from, ...extraDays].sort()[0];
    // Every row from the earliest day needed, plus the last one before it (the carried-in balance). The
    // second branch is parenthesized so its ORDER BY picks the latest row, not the union's order.
    const rows = await db.execute<{ account_id: string; d: string; cents: string }>(sql`
      select account_id, snapshot_date::text as d, balance_cents::text as cents
      from ${accountBalanceSnapshots}
      where account_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) and snapshot_date >= ${earliest}::date
      union all
      (select distinct on (account_id) account_id, snapshot_date::text, balance_cents::text
       from ${accountBalanceSnapshots}
       where account_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) and snapshot_date < ${earliest}::date
       order by account_id, snapshot_date desc)
    `);
    for (const r of rows) series.set(r.account_id, [...(series.get(r.account_id) ?? []), { date: r.d, cents: toCents(r.cents) }]);
    for (const s of series.values()) s.sort((a, b) => a.date.localeCompare(b.date));
  }
  return {
    /** The balance at the end of `day` (the last one recorded on or before it), null before the first. */
    at(accountId: string, day: ISODate): Cents | null {
      const s = series.get(accountId);
      if (!s) return null;
      let found: Cents | null = null;
      for (const p of s) {
        if (p.date > day) break;
        found = p.cents;
      }
      return found;
    },
    /** The earliest balance known, standing in for the days before an account's history starts. */
    first(accountId: string): Cents | null {
      return series.get(accountId)?.[0]?.cents ?? null;
    },
  };
}

/**
 * Month-end amounts of category goals over the caller's accounts: what the category's rolling budget
 * has built up (budgeted − spent since its first budgeted month), Budget's "available" for it. Money
 * moved to savings is a transfer, which no category total counts, so a savings category works the same
 * way: what was budgeted to it and not spent from it. Also which of them have any budget amount.
 */
async function categoryHistory(list: GoalRow[], visible: AccessibleAccount[], index: Map<string, CategoryMeta>, today: ISODate, range: ISOMonth[]) {
  const out = new Map<string, GoalPoint[]>();
  const budgeted = new Set<string>();
  const wanted = list.filter((g) => g.tracking === "category" && g.categoryId && index.get(g.categoryId)?.mine);
  if (!wanted.length) return { points: out, budgeted };
  const thisMonth = today.slice(0, 7);
  const catIds = [...new Set(wanted.map((g) => g.categoryId!))];
  const accountIds = visible.map((a) => a.id);

  const allocations = await db
    .select({ categoryId: budgetAllocations.categoryId, month: budgetAllocations.month, cents: budgetAllocations.budgetedCents })
    .from(budgetAllocations)
    .where(and(inArray(budgetAllocations.categoryId, catIds), lte(budgetAllocations.month, monthStart(thisMonth))));
  const budgets = new Map<string, Map<ISOMonth, Cents>>();
  let first = range[0];
  for (const a of allocations) {
    if (a.cents !== 0) budgeted.add(a.categoryId);
    const m = a.month.slice(0, 7);
    if (m < first) first = m;
    const per = budgets.get(a.categoryId) ?? new Map<ISOMonth, Cents>();
    per.set(m, a.cents);
    budgets.set(a.categoryId, per);
  }
  const flows = (await flowsByMonthCategory(accountIds, monthStart(first), today)).filter((f) => f.categoryId && catIds.includes(f.categoryId));

  for (const g of wanted) {
    const meta = index.get(g.categoryId!)!;
    const net = new Map<ISOMonth, Cents>();
    for (const f of flows) if (f.categoryId === g.categoryId) net.set(f.month, f.net);
    const per = budgets.get(g.categoryId!) ?? new Map<ISOMonth, Cents>();
    const months = [...new Set([...per.keys(), ...net.keys(), ...range])].filter((m) => m <= thisMonth).sort();
    const history: MonthAmounts[] = months.map((m) => ({ month: m, budgeted: per.get(m) ?? 0, used: usageFromActivity(meta.groupKind, net.get(m) ?? 0) }));
    out.set(g.id, envelopePoints(history, range));
  }
  return { points: out, budgeted };
}

/** Readable goals for "Export my data": family goals and the caller's own, with what they follow. */
export async function goalsForExport(auth: AuthContext, visibleAccountIds: Set<string>, label: (id: string | null) => string | null) {
  const rows = await db.select().from(goals).where(goalVisibleWhere(auth)).orderBy(asc(goals.sortOrder), asc(goals.createdAt));
  if (!rows.length) return [];
  const links = await db
    .select({ goalId: goalAccounts.goalId, accountId: goalAccounts.accountId })
    .from(goalAccounts)
    .where(inArray(goalAccounts.goalId, rows.map((g) => g.id)));
  return rows.map((g) => ({
    name: g.name,
    scope: g.scope,
    tracking: g.tracking,
    targetCents: g.targetCents,
    targetMonth: toMonth(g.targetMonth),
    repeatMonths: g.repeatMonths,
    monthlyCents: g.monthlyCents,
    countFrom: g.countFrom,
    accountIds: links.filter((l) => l.goalId === g.id && visibleAccountIds.has(l.accountId)).map((l) => l.accountId),
    category: g.tracking === "category" ? label(g.categoryId) : null,
    manualCents: g.manualCents,
    archived: g.archivedAt != null,
  }));
}
