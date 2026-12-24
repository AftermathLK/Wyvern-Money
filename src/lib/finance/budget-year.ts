import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import type { ISOMonth } from "@/lib/dates";
import { sumCents, type Cents } from "@/lib/money";
import { usageFromActivity } from "./budget";

/**
 * Budget → Year (pure): months across, categories down. Every cell is exactly what the Budget page shows for that
 * category in that month (budgeted, and spent or received as `usageFromActivity`), so the year is its twelve months.
 * The difference is the month's own: budgeted − spent, or received − budgeted for income, so more is always better.
 * A rollover envelope's carry-in isn't part of it (the Budget page's "Available" has it).
 */

export interface YearCategory {
  id: string;
  name: string;
  groupId: string;
  groupName: string;
  groupSort: number;
  kind: CategoryGroupKind;
  isHidden: boolean;
}

export interface MonthOutside {
  uncategorizedOutflow: Cents;
  uncategorizedInflow: Cents;
  outOfScopeOutflow: Cents;
}

export interface BudgetYearInput {
  /** The year's twelve months, January first. */
  months: ISOMonth[];
  /** Year to date runs through this month (inclusive); before the year = none, after it = all twelve. */
  ytdThrough: ISOMonth;
  /** In budget scope, in the Budget page's order. */
  categories: YearCategory[];
  budgets: Map<string, Map<ISOMonth, Cents>>;
  /** Signed net of each category's line items by month. */
  nets: Map<string, Map<ISOMonth, Cents>>;
  outside: Map<ISOMonth, MonthOutside>;
}

export interface YearCell {
  budgeted: Cents;
  used: Cents;
  diff: Cents;
}

export interface YearLine {
  cells: YearCell[];
  ytd: YearCell;
}

export interface YearRow extends YearLine {
  categoryId: string;
  name: string;
  kind: CategoryGroupKind;
}

export interface YearGroup extends YearLine {
  id: string;
  name: string;
  kind: CategoryGroupKind;
  rows: YearRow[];
}

export interface BudgetYear {
  months: ISOMonth[];
  /** How many of the months count toward year to date. */
  ytdMonths: number;
  groups: YearGroup[];
  income: YearLine;
  /** Fixed, everyday and savings categories together (the Budget page's "spent"). */
  expense: YearLine;
  /** Spending the budget doesn't hold: uncategorized, or in categories outside this scope. */
  outsideSpending: { cells: Cents[]; ytd: Cents };
  uncategorizedIncome: { cells: Cents[]; ytd: Cents };
}

export function yearDiff(kind: CategoryGroupKind, budgeted: Cents, used: Cents): Cents {
  return kind === "income" ? used - budgeted : budgeted - used;
}

function cellOf(kind: CategoryGroupKind, budgeted: Cents, used: Cents): YearCell {
  return { budgeted, used, diff: yearDiff(kind, budgeted, used) };
}

function addLines(kind: CategoryGroupKind, lines: YearLine[], n: number, ytdMonths: number): YearLine {
  const cells = Array.from({ length: n }, (_, i) =>
    cellOf(kind, sumCents(lines.map((l) => l.cells[i].budgeted)), sumCents(lines.map((l) => l.cells[i].used))),
  );
  return { cells, ytd: ytdOf(kind, cells, ytdMonths) };
}

function ytdOf(kind: CategoryGroupKind, cells: YearCell[], ytdMonths: number): YearCell {
  const part = cells.slice(0, ytdMonths);
  return cellOf(kind, sumCents(part.map((c) => c.budgeted)), sumCents(part.map((c) => c.used)));
}

export function budgetYear(input: BudgetYearInput): BudgetYear {
  const { months } = input;
  const ytdMonths = months.filter((m) => m <= input.ytdThrough).length;
  const groups = new Map<string, { sortKey: number; id: string; name: string; kind: CategoryGroupKind; rows: YearRow[] }>();
  for (const c of input.categories) {
    const budgets = input.budgets.get(c.id);
    const nets = input.nets.get(c.id);
    const cells = months.map((m) => cellOf(c.kind, budgets?.get(m) ?? 0, usageFromActivity(c.kind, nets?.get(m) ?? 0)));
    // Like the Budget page, a hidden category shows only where it has something.
    if (c.isHidden && cells.every((x) => x.budgeted === 0 && x.used === 0)) continue;
    const row: YearRow = { categoryId: c.id, name: c.name, kind: c.kind, cells, ytd: ytdOf(c.kind, cells, ytdMonths) };
    const g = groups.get(c.groupId) ?? { id: c.groupId, name: c.groupName, kind: c.kind, rows: [], sortKey: c.groupSort };
    g.rows.push(row);
    groups.set(c.groupId, g);
  }
  const sorted = [...groups.values()].sort((a, b) => a.sortKey - b.sortKey);
  const out: YearGroup[] = sorted.map((g) => ({ id: g.id, name: g.name, kind: g.kind, rows: g.rows, ...addLines(g.kind, g.rows, months.length, ytdMonths) }));
  const rows = out.flatMap((g) => g.rows);

  const outsideCells = months.map((m) => {
    const o = input.outside.get(m);
    return o ? o.uncategorizedOutflow + o.outOfScopeOutflow : 0;
  });
  const inflowCells = months.map((m) => input.outside.get(m)?.uncategorizedInflow ?? 0);
  return {
    months,
    ytdMonths,
    groups: out,
    income: addLines(
      "income",
      rows.filter((r) => r.kind === "income"),
      months.length,
      ytdMonths,
    ),
    expense: addLines(
      "variable",
      rows.filter((r) => r.kind !== "income"),
      months.length,
      ytdMonths,
    ),
    outsideSpending: { cells: outsideCells, ytd: sumCents(outsideCells.slice(0, ytdMonths)) },
    uncategorizedIncome: { cells: inflowCells, ytd: sumCents(inflowCells.slice(0, ytdMonths)) },
  };
}

/** January to December of the year `month` falls in. */
export function yearMonths(month: ISOMonth): ISOMonth[] {
  const y = month.slice(0, 4);
  return Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}` as ISOMonth);
}
