/**
 * Pure report math (no I/O) for the Reports pages: the period a report covers, cash flow by month,
 * the category × month matrix, year over year and merchant totals. All values are integer cents.
 *
 * What counts as spending, income or money set aside follows `classifyFlows` exactly (see
 * `viewAmount`), so a report's figure for a month always equals Overview's figure for that month.
 * Other members' personal categories arrive masked from the category index and are pooled into one
 * row per member here; such a row never carries their category ids.
 */
import type { CategoryGroupKind } from "@/lib/db/schema";
import { addMonths, monthEnd, monthStart, type ISODate, type ISOMonth } from "@/lib/dates";
import { divideCents, negateCents, percentBps, sumCents, type Cents } from "@/lib/money";
import { classifyFlows, type FlowTotals } from "./budget";

// -------------------------------------------------------------------------------------------------
// Periods
// -------------------------------------------------------------------------------------------------

export const REPORT_PERIODS = ["12m", "24m", "ytd", "year"] as const;
/** "month" = the selected month alone; only Reports → Flow offers it. */
export type ReportPeriod = (typeof REPORT_PERIODS)[number] | "month";
export const FLOW_PERIODS = ["month", "12m", "ytd", "year"] as const satisfies readonly ReportPeriod[];

export const PERIOD_LABELS: Record<ReportPeriod, string> = {
  month: "One month",
  "12m": "Last 12 months",
  "24m": "Last 24 months",
  ytd: "Year to date",
  year: "Calendar year",
};

export function parseReportPeriod(
  v: unknown,
  allowed: readonly ReportPeriod[] = REPORT_PERIODS,
  fallback: ReportPeriod = "12m",
): ReportPeriod {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as ReportPeriod) : fallback;
}

export interface ReportRange {
  period: ReportPeriod;
  months: ISOMonth[];
  from: ISODate;
  to: ISODate;
  /** The period before it was cut to the months with data: a calendar year is January to December. */
  whole: { from: ISODate; to: ISODate };
  /** The current month, when the range ends in it: its figures are "so far". */
  partialMonth: ISOMonth | null;
  /** Months that count toward averages: every month but a partial current one. */
  fullMonths: number;
  /** Set when the household's history starts after the period would: the range starts there instead. */
  historyStart: ISOMonth | null;
}

export function monthsBetween(from: ISOMonth, to: ISOMonth): ISOMonth[] {
  const out: ISOMonth[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/**
 * The months a report covers. It ends at the selected month (never past the current one); a
 * calendar year runs Jan–Dec of the selected month's year, up to the current month. Months before
 * the first transaction are left out so they don't drag averages down.
 */
export function resolveRange(period: ReportPeriod, selected: ISOMonth, today: ISODate, firstDataMonth: ISOMonth | null): ReportRange {
  const current = today.slice(0, 7);
  const end = selected > current ? current : selected;
  const year = end.slice(0, 4);
  let start: ISOMonth;
  let last = end;
  if (period === "month") start = end;
  else if (period === "24m") start = addMonths(end, -23);
  else if (period === "ytd") start = `${year}-01`;
  else if (period === "year") {
    start = `${year}-01`;
    last = `${year}-12` > current ? current : `${year}-12`;
  } else start = addMonths(end, -11);

  const whole = { from: monthStart(start), to: monthEnd(period === "year" ? `${year}-12` : last) };
  let historyStart: ISOMonth | null = null;
  if (firstDataMonth && firstDataMonth > start) {
    historyStart = firstDataMonth;
    start = firstDataMonth <= last ? firstDataMonth : last;
  }
  const months = monthsBetween(start, last);
  const partialMonth = last === current ? current : null;
  return {
    period,
    months,
    from: monthStart(start),
    to: monthEnd(last),
    whole,
    partialMonth,
    fullMonths: months.length - (partialMonth ? 1 : 0),
    historyStart,
  };
}

// -------------------------------------------------------------------------------------------------
// Views: which flows a report counts
// -------------------------------------------------------------------------------------------------

export type FlowView = "spending" | "income" | "savings";
export const FLOW_VIEWS: readonly FlowView[] = ["spending", "income", "savings"];
export const VIEW_LABELS: Record<FlowView, string> = {
  spending: "Spending",
  income: "Income",
  savings: "Set aside",
};

export function parseFlowView(v: unknown): FlowView {
  return typeof v === "string" && (FLOW_VIEWS as readonly string[]).includes(v) ? (v as FlowView) : "spending";
}

export interface Flow {
  inflow: Cents;
  outflow: Cents;
  net: Cents;
}

export interface MonthFlow extends Flow {
  month: ISOMonth;
  categoryId: string | null;
}

export interface CategoryFlow extends Flow {
  categoryId: string | null;
}

export type KindOf = (categoryId: string | null) => CategoryGroupKind | null;

/**
 * What a category's flows add to a view (positive = more spent / received / set aside), or null
 * when the category isn't part of that view. Mirrors `classifyFlows`: a refund in an expense
 * category lowers its spending; an uncategorized row counts as income when money came in and as
 * spending when it went out.
 */
export function viewAmount(view: FlowView, kind: CategoryGroupKind | null, f: Flow): Cents | null {
  if (view === "spending") {
    if (kind === "fixed" || kind === "variable") return negateCents(f.net);
    return kind === null ? negateCents(f.outflow) : null;
  }
  if (view === "income") {
    if (kind === "income") return f.net;
    return kind === null ? f.inflow : null;
  }
  return kind === "savings" ? negateCents(f.net) : null;
}

/** One signed line item as a flow. */
export function itemFlow(amountCents: Cents): Flow {
  return {
    inflow: amountCents > 0 ? amountCents : 0,
    outflow: amountCents < 0 ? amountCents : 0,
    net: amountCents,
  };
}

// -------------------------------------------------------------------------------------------------
// Cash flow
// -------------------------------------------------------------------------------------------------

export interface CashFlowFigures extends FlowTotals {
  /** Income − spending (money set aside is still part of it). */
  netCents: Cents;
}

export interface CashFlowRow extends CashFlowFigures {
  month: ISOMonth;
  partial: boolean;
}

export interface CashFlowReport {
  rows: CashFlowRow[];
  total: CashFlowFigures;
  /** Per full month (a partial current month is left out); null when there is none. */
  average: CashFlowFigures | null;
}

function withNet(t: FlowTotals): CashFlowFigures {
  return { ...t, netCents: t.incomeCents - t.expenseCents };
}

export function cashFlowReport(range: ReportRange, flows: MonthFlow[], kindOf: KindOf): CashFlowReport {
  const inRange = new Set(range.months);
  const byMonth = new Map<ISOMonth, { kind: CategoryGroupKind | null; inflow: Cents; outflow: Cents }[]>();
  for (const f of flows) {
    if (!inRange.has(f.month)) continue;
    const list = byMonth.get(f.month) ?? [];
    list.push({
      kind: kindOf(f.categoryId),
      inflow: f.inflow,
      outflow: f.outflow,
    });
    byMonth.set(f.month, list);
  }
  const rows = range.months.map((month) => ({
    month,
    partial: month === range.partialMonth,
    ...withNet(classifyFlows(byMonth.get(month) ?? [])),
  }));
  const total = withNet(classifyFlows([...byMonth.values()].flat()));
  if (range.fullMonths <= 0) return { rows, total, average: null };

  const full = classifyFlows(range.months.filter((m) => m !== range.partialMonth).flatMap((m) => byMonth.get(m) ?? []));
  const n = range.fullMonths;
  const incomeCents = divideCents(full.incomeCents, n);
  const expenseCents = divideCents(full.expenseCents, n);
  return {
    rows,
    total,
    average: {
      incomeCents,
      expenseCents,
      savingsCents: divideCents(full.savingsCents, n),
      savingsRateBps: full.savingsRateBps,
      netCents: incomeCents - expenseCents,
    },
  };
}

// -------------------------------------------------------------------------------------------------
// Category rows
// -------------------------------------------------------------------------------------------------

/** The parts of the category index a report needs (`CategoryMeta` satisfies it). */
export interface CategoryInfo {
  label: string;
  groupId: string;
  groupName: string;
  groupSort: number;
  sort: number;
  /** Family category, or the viewer's own personal one. */
  mine: boolean;
  ownerUserId: string | null;
}

export const UNCATEGORIZED_KEY = "uncategorized";
const MASKED_GROUP = "masked";
const LAST_GROUP_SORT = Number.MAX_SAFE_INTEGER;

export interface RowIdentity {
  key: string;
  label: string;
  groupKey: string;
  groupLabel: string;
  groupSort: number;
  sort: number;
  /** Another member's personal categories, pooled: label only, no ids, no drill-down. */
  masked: boolean;
  uncategorized: boolean;
}

/** The report row a category's flows belong to. */
export function rowIdentity(categoryId: string | null, meta: CategoryInfo | undefined): RowIdentity {
  if (!categoryId || !meta) {
    return {
      key: UNCATEGORIZED_KEY,
      label: "Uncategorized",
      groupKey: UNCATEGORIZED_KEY,
      groupLabel: "Uncategorized",
      groupSort: LAST_GROUP_SORT,
      sort: 0,
      masked: false,
      uncategorized: true,
    };
  }
  if (!meta.mine) {
    return {
      key: `masked:${meta.ownerUserId ?? "unknown"}`,
      label: meta.label,
      groupKey: MASKED_GROUP,
      groupLabel: "Other members",
      groupSort: LAST_GROUP_SORT - 1,
      sort: 0,
      masked: true,
      uncategorized: false,
    };
  }
  return {
    key: categoryId,
    label: meta.label,
    groupKey: meta.groupId,
    groupLabel: meta.groupName,
    groupSort: meta.groupSort,
    sort: meta.sort,
    masked: false,
    uncategorized: false,
  };
}

export interface CategoryRow extends RowIdentity {
  /** Categories folded into this row; empty for a masked row. */
  categoryIds: string[];
  cells: Cents[];
  total: Cents;
  average: Cents | null;
  shareBps: number;
}

export interface CategoryGroupBlock {
  key: string;
  label: string;
  cells: Cents[];
  total: Cents;
  average: Cents | null;
  shareBps: number;
  rows: CategoryRow[];
}

export interface CategoryMatrix {
  view: FlowView;
  months: ISOMonth[];
  groups: CategoryGroupBlock[];
  /** Column totals. */
  cells: Cents[];
  total: Cents;
  average: Cents | null;
}

function averageOf(range: ReportRange, cells: Cents[]): Cents | null {
  if (range.fullMonths <= 0) return null;
  const full = cells.filter((_, i) => range.months[i] !== range.partialMonth);
  return divideCents(sumCents(full), range.fullMonths);
}

function byLabel(a: { label: string }, b: { label: string }) {
  return a.label.localeCompare(b.label);
}

/** Categories × months for one view, grouped like the budget, biggest rows first within a group. */
export function categoryMatrix(
  range: ReportRange,
  flows: MonthFlow[],
  index: ReadonlyMap<string, CategoryInfo & { groupKind: CategoryGroupKind }>,
  view: FlowView,
): CategoryMatrix {
  const col = new Map(range.months.map((m, i) => [m, i]));
  const rows = new Map<string, CategoryRow>();
  for (const f of flows) {
    const i = col.get(f.month);
    if (i === undefined) continue;
    const meta = f.categoryId ? index.get(f.categoryId) : undefined;
    const amount = viewAmount(view, meta?.groupKind ?? null, f);
    if (amount === null) continue;
    const id = rowIdentity(f.categoryId, meta);
    let row = rows.get(id.key);
    if (!row) {
      row = {
        ...id,
        categoryIds: [],
        cells: range.months.map(() => 0),
        total: 0,
        average: null,
        shareBps: 0,
      };
      rows.set(id.key, row);
    }
    row.cells[i] += amount;
    if (f.categoryId && meta && !id.masked && !row.categoryIds.includes(f.categoryId)) row.categoryIds.push(f.categoryId);
  }

  const kept = [...rows.values()].filter((r) => r.cells.some((c) => c !== 0));
  for (const r of kept) {
    r.total = sumCents(r.cells);
    r.average = averageOf(range, r.cells);
  }
  const cells = range.months.map((_, i) => sumCents(kept.map((r) => r.cells[i])));
  const total = sumCents(cells);
  for (const r of kept) r.shareBps = total > 0 ? percentBps(r.total, total) : 0;

  const byGroup = new Map<string, CategoryRow[]>();
  for (const r of kept) byGroup.set(r.groupKey, [...(byGroup.get(r.groupKey) ?? []), r]);
  const blocks: CategoryGroupBlock[] = [...byGroup.values()]
    .sort((a, b) => a[0].groupSort - b[0].groupSort || a[0].groupLabel.localeCompare(b[0].groupLabel))
    .map((groupRows) => {
      groupRows.sort((a, b) => b.total - a.total || a.sort - b.sort || byLabel(a, b));
      const gCells = range.months.map((_, i) => sumCents(groupRows.map((r) => r.cells[i])));
      const gTotal = sumCents(gCells);
      return {
        key: groupRows[0].groupKey,
        label: groupRows[0].groupLabel,
        cells: gCells,
        total: gTotal,
        average: averageOf(range, gCells),
        shareBps: total > 0 ? percentBps(gTotal, total) : 0,
        rows: groupRows,
      };
    });
  return {
    view,
    months: range.months,
    groups: blocks,
    cells,
    total,
    average: averageOf(range, cells),
  };
}

// -------------------------------------------------------------------------------------------------
// Year over year
// -------------------------------------------------------------------------------------------------

export interface YoyWindow {
  year: number;
  /** The last month compared (the selected month, never past the current one). */
  month: ISOMonth;
  thisFrom: ISODate;
  thisTo: ISODate;
  lastFrom: ISODate;
  lastTo: ISODate;
  /** The compared stretch ends today, inside the current month. */
  partial: boolean;
}

/**
 * This year from Jan 1 through the selected month, against the same stretch a year earlier. In
 * the current month both years stop at today's day of the month, so a half month isn't compared
 * with a whole one.
 */
export function yoyWindow(selected: ISOMonth, today: ISODate): YoyWindow {
  const current = today.slice(0, 7);
  const month = selected > current ? current : selected;
  const year = Number(month.slice(0, 4));
  const thisTo = month === current ? today : monthEnd(month);
  const lastMonth = addMonths(month, -12);
  // A month's last day maps to that month's last day (Feb 28 ↔ Feb 29); any other day to the same date.
  const lastTo = thisTo === monthEnd(month) ? monthEnd(lastMonth) : `${lastMonth}-${thisTo.slice(8, 10)}`;
  return {
    year,
    month,
    thisFrom: `${year}-01-01`,
    thisTo,
    lastFrom: `${year - 1}-01-01`,
    lastTo,
    partial: thisTo !== monthEnd(month),
  };
}

export interface YoyMonth {
  /** This year's month ("2026-03"); last year's is the same month a year earlier. */
  month: ISOMonth;
  thisCents: Cents | null;
  lastCents: Cents;
  /** This year's figure is the current month so far. */
  partial: boolean;
}

/** Jan–Dec of the window's year against the year before, by month; this year stops at the window. */
export function yoyMonths(w: YoyWindow, flows: MonthFlow[], kindOf: KindOf, view: FlowView): YoyMonth[] {
  const totals = new Map<ISOMonth, Cents>();
  for (const f of flows) {
    const amount = viewAmount(view, kindOf(f.categoryId), f);
    if (amount !== null) totals.set(f.month, (totals.get(f.month) ?? 0) + amount);
  }
  const current = w.partial ? w.month : null;
  return monthsBetween(`${w.year}-01`, `${w.year}-12`).map((month) => ({
    month,
    thisCents: month <= w.month ? (totals.get(month) ?? 0) : null,
    lastCents: totals.get(addMonths(month, -12)) ?? 0,
    partial: month === current,
  }));
}

export interface YoyRow extends RowIdentity {
  categoryIds: string[];
  lastCents: Cents;
  thisCents: Cents;
  changeCents: Cents;
  /** Change relative to last year; null when last year had nothing. */
  changeBps: number | null;
}

export interface YoyComparison {
  rows: YoyRow[];
  lastCents: Cents;
  thisCents: Cents;
  changeCents: Cents;
  changeBps: number | null;
}

function changeBpsOf(last: Cents, change: Cents): number | null {
  return last === 0 ? null : percentBps(change, Math.abs(last));
}

/** Per-category totals for the two stretches of a `YoyWindow`, biggest change first. */
export function yoyCategories(
  thisFlows: CategoryFlow[],
  lastFlows: CategoryFlow[],
  index: ReadonlyMap<string, CategoryInfo & { groupKind: CategoryGroupKind }>,
  view: FlowView,
): YoyComparison {
  const rows = new Map<string, YoyRow>();
  const add = (flows: CategoryFlow[], side: "thisCents" | "lastCents") => {
    for (const f of flows) {
      const meta = f.categoryId ? index.get(f.categoryId) : undefined;
      const amount = viewAmount(view, meta?.groupKind ?? null, f);
      if (amount === null) continue;
      const id = rowIdentity(f.categoryId, meta);
      let row = rows.get(id.key);
      if (!row) {
        row = {
          ...id,
          categoryIds: [],
          lastCents: 0,
          thisCents: 0,
          changeCents: 0,
          changeBps: null,
        };
        rows.set(id.key, row);
      }
      row[side] += amount;
      if (f.categoryId && meta && !id.masked && !row.categoryIds.includes(f.categoryId)) row.categoryIds.push(f.categoryId);
    }
  };
  add(thisFlows, "thisCents");
  add(lastFlows, "lastCents");
  const kept = [...rows.values()].filter((r) => r.thisCents !== 0 || r.lastCents !== 0);
  for (const r of kept) {
    r.changeCents = r.thisCents - r.lastCents;
    r.changeBps = changeBpsOf(r.lastCents, r.changeCents);
  }
  kept.sort((a, b) => Math.abs(b.changeCents) - Math.abs(a.changeCents) || byLabel(a, b));
  const thisCents = sumCents(kept.map((r) => r.thisCents));
  const lastCents = sumCents(kept.map((r) => r.lastCents));
  return {
    rows: kept,
    thisCents,
    lastCents,
    changeCents: thisCents - lastCents,
    changeBps: changeBpsOf(lastCents, thisCents - lastCents),
  };
}

// -------------------------------------------------------------------------------------------------
// Merchants
// -------------------------------------------------------------------------------------------------

/** One merchant's line items in one category, summed (from SQL). */
export interface MerchantCategoryFlow extends CategoryFlow {
  key: string;
  /** Line items in the group, and those of them that took money out. */
  count: number;
  outCount: number;
  lastDate: ISODate;
}

export interface MerchantRow {
  key: string;
  name: string;
  spendCents: Cents;
  count: number;
  averageCents: Cents;
  lastDate: ISODate;
  shareBps: number;
}

/**
 * Spending per merchant, biggest first. Merchants whose refunds cancel their spending aren't listed; what they gave back beyond it
 * (`givenBack`, negative) is in the total, which is Cash flow's.
 */
export function merchantRows(
  groups: MerchantCategoryFlow[],
  names: ReadonlyMap<string, string>,
  kindOf: KindOf,
): { rows: MerchantRow[]; totalCents: Cents; givenBack: { count: number; cents: Cents } } {
  const acc = new Map<string, { spend: Cents; count: number; lastDate: ISODate }>();
  for (const g of groups) {
    const kind = kindOf(g.categoryId);
    const amount = viewAmount("spending", kind, g);
    if (amount === null) continue;
    const a = acc.get(g.key) ?? { spend: 0, count: 0, lastDate: g.lastDate };
    a.spend += amount;
    a.count += kind === null ? g.outCount : g.count;
    if (g.lastDate > a.lastDate) a.lastDate = g.lastDate;
    acc.set(g.key, a);
  }
  const rows: MerchantRow[] = [];
  for (const [key, a] of acc) {
    if (a.spend <= 0) continue;
    rows.push({
      key,
      name: names.get(key) ?? key,
      spendCents: a.spend,
      count: a.count,
      averageCents: a.count > 0 ? divideCents(a.spend, a.count) : a.spend,
      lastDate: a.lastDate,
      shareBps: 0,
    });
  }
  const listed = sumCents(rows.map((r) => r.spendCents));
  const back = [...acc.values()].filter((a) => a.spend < 0).map((a) => a.spend);
  const givenBack = { count: back.length, cents: sumCents(back) };
  for (const r of rows) r.shareBps = percentBps(r.spendCents, listed);
  rows.sort((a, b) => b.spendCents - a.spendCents || a.name.localeCompare(b.name));
  return { rows, totalCents: listed + givenBack.cents, givenBack };
}

export interface MerchantLineItem {
  transactionId: string;
  date: ISODate;
  categoryId: string | null;
  amountCents: Cents;
}

export interface MerchantSummary {
  months: ISOMonth[];
  /** Spending per month of the range. */
  cells: Cents[];
  spendCents: Cents;
  count: number;
  averageCents: Cents;
  /** Per full month; null when the range has none. */
  monthlyCents: Cents | null;
  /** Where the spending was categorized, biggest first. */
  categories: (RowIdentity & { spendCents: Cents })[];
}

/** One merchant's spending by month and by category. Items that aren't spending are left out. */
export function merchantSummary(
  range: ReportRange,
  items: MerchantLineItem[],
  index: ReadonlyMap<string, CategoryInfo & { groupKind: CategoryGroupKind }>,
): MerchantSummary {
  const col = new Map(range.months.map((m, i) => [m, i]));
  const cells = range.months.map(() => 0);
  const cats = new Map<string, RowIdentity & { spendCents: Cents }>();
  let count = 0;
  for (const it of items) {
    const i = col.get(it.date.slice(0, 7));
    if (i === undefined) continue;
    const meta = it.categoryId ? index.get(it.categoryId) : undefined;
    const kind = meta?.groupKind ?? null;
    const amount = viewAmount("spending", kind, itemFlow(it.amountCents));
    if (amount === null || (kind === null && it.amountCents >= 0)) continue;
    cells[i] += amount;
    count += 1;
    const id = rowIdentity(it.categoryId, meta);
    const c = cats.get(id.key) ?? { ...id, spendCents: 0 };
    c.spendCents += amount;
    cats.set(id.key, c);
  }
  const spendCents = sumCents(cells);
  return {
    months: range.months,
    cells,
    spendCents,
    count,
    averageCents: count > 0 ? divideCents(spendCents, count) : 0,
    monthlyCents: averageOf(range, cells),
    categories: [...cats.values()].filter((c) => c.spendCents !== 0).sort((a, b) => b.spendCents - a.spendCents || byLabel(a, b)),
  };
}
