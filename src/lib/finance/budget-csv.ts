/**
 * Budget CSVs (pure), with the Reports CSV rules (`report-csv.ts`): text quoted, formula-looking cells get a leading
 * apostrophe, money as plain decimals. One for a month (the Budget page) and one for a year (Budget → Year).
 */
import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import { formatMonthLabel, type ISOMonth } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import type { BudgetYear, YearCell } from "./budget-year";
import { csvMoney, toCsv, type CsvCell } from "./report-csv";

export const BUDGET_KIND_LABELS: Record<CategoryGroupKind, string> = {
  income: "Income",
  fixed: "Fixed bills",
  variable: "Everyday spending",
  savings: "Savings",
};

export interface BudgetMonthCsvRow {
  group: string;
  category: string;
  kind: CategoryGroupKind;
  budgeted: Cents;
  used: Cents;
  carryIn: Cents;
  available: Cents;
}

export interface BudgetMonthCsvInput {
  rows: BudgetMonthCsvRow[];
  uncategorizedOutflow: Cents;
  uncategorizedInflow: Cents;
  outOfScopeOutflow: Cents;
}

const diffOf = (kind: CategoryGroupKind, budgeted: Cents, used: Cents) => (kind === "income" ? used - budgeted : budgeted - used);

/** The Budget page's month: one line per category, then what the budget doesn't hold. */
export function budgetMonthCsv(d: BudgetMonthCsvInput): string {
  const header = ["Group", "Category", "Kind", "Budgeted", "Spent or received", "Difference", "Carried in", "Available"];
  const rows: CsvCell[][] = d.rows.map((r) => [
    r.group,
    r.category,
    BUDGET_KIND_LABELS[r.kind],
    csvMoney(r.budgeted),
    csvMoney(r.used),
    csvMoney(diffOf(r.kind, r.budgeted, r.used)),
    csvMoney(r.carryIn),
    csvMoney(r.available),
  ]);
  const extra = (label: string, cents: Cents): CsvCell[] => ["Not in the budget", label, null, null, csvMoney(cents), null, null, null];
  if (d.uncategorizedOutflow) rows.push(extra("Uncategorized spending", d.uncategorizedOutflow));
  if (d.uncategorizedInflow) rows.push(extra("Uncategorized income", d.uncategorizedInflow));
  if (d.outOfScopeOutflow) rows.push(extra("Spending in categories outside this view", d.outOfScopeOutflow));
  return toCsv(header, rows);
}

/** Budget → Year: three columns a month (budgeted, spent or received, difference), then year to date. */
export function budgetYearCsv(y: BudgetYear): string {
  const ytdLabel = y.ytdMonths ? `Year to date (through ${formatMonthLabel(y.months[y.ytdMonths - 1])})` : "Year to date";
  const header = [
    "Group",
    "Category",
    "Kind",
    ...y.months.flatMap((m: ISOMonth) => [`${m} budgeted`, `${m} spent or received`, `${m} difference`]),
    `${ytdLabel} budgeted`,
    `${ytdLabel} spent or received`,
    `${ytdLabel} difference`,
  ];
  const cells = (list: YearCell[], ytd: YearCell): CsvCell[] =>
    [...list, ytd].flatMap((c) => [csvMoney(c.budgeted), csvMoney(c.used), csvMoney(c.diff)]);
  const rows: CsvCell[][] = [];
  for (const g of y.groups) for (const r of g.rows) rows.push([g.name, r.name, BUDGET_KIND_LABELS[r.kind], ...cells(r.cells, r.ytd)]);
  rows.push(["Total", "Income", null, ...cells(y.income.cells, y.income.ytd)]);
  rows.push(["Total", "Spending and savings", null, ...cells(y.expense.cells, y.expense.ytd)]);
  const only = (list: Cents[], ytd: Cents): CsvCell[] => [...list, ytd].flatMap((c) => [null, csvMoney(c), null]);
  if (y.outsideSpending.ytd || y.outsideSpending.cells.some(Boolean)) {
    rows.push(["Not in the budget", "Uncategorized or outside this view", null, ...only(y.outsideSpending.cells, y.outsideSpending.ytd)]);
  }
  if (y.uncategorizedIncome.ytd || y.uncategorizedIncome.cells.some(Boolean)) {
    rows.push(["Not in the budget", "Uncategorized income", null, ...only(y.uncategorizedIncome.cells, y.uncategorizedIncome.ytd)]);
  }
  return toCsv(header, rows);
}

/** "wyvern-money-budget-2026-03.csv", "wyvern-money-budget-2026.csv" */
export function budgetFileName(period: string): string {
  return `wyvern-money-budget-${period}.csv`;
}
