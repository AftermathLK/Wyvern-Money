/**
 * Pure budget math (no I/O): category activity, monthly_reset vs rollover_envelope availability,
 * day-of-month pace, Safe-to-Spend and household cash-flow classification. All values are integer
 * cents; "activity" is the signed net of a category's line items (outflows negative).
 */
import type { BudgetMode, CategoryGroupKind } from "@/lib/db/schema";
import { addMonths, daysInMonth, type ISODate, type ISOMonth } from "@/lib/dates";
import { divideCents, sumCents, type Cents } from "@/lib/money";

/**
 * Spending (positive = money out) for expense-like kinds; money received for income.
 * A refund inside an expense category lowers its spending.
 */
export function usageFromActivity(kind: CategoryGroupKind, activity: Cents): Cents {
  return kind === "income" ? activity : activity === 0 ? 0 : -activity;
}

export interface MonthAmounts {
  month: ISOMonth;
  budgeted: Cents;
  /** usageFromActivity() of that month. */
  used: Cents;
}

/**
 * Rollover carried INTO `month`: Σ (budgeted − used) over every earlier month starting at the
 * category's first budgeted month. Overspending carries forward as a negative amount.
 */
export function rolloverCarryIn(history: MonthAmounts[], month: ISOMonth): Cents {
  const earlier = history.filter((h) => h.month < month).sort((a, b) => a.month.localeCompare(b.month));
  const firstBudgeted = earlier.find((h) => h.budgeted !== 0)?.month;
  if (!firstBudgeted) return 0;
  return sumCents(earlier.filter((h) => h.month >= firstBudgeted).map((h) => h.budgeted - h.used));
}

/** What is left to spend in the category this month. Income categories: still expected. */
export function availableAmount(mode: BudgetMode, kind: CategoryGroupKind, carryIn: Cents, budgeted: Cents, used: Cents): Cents {
  if (kind === "income") return budgeted - used;
  return (mode === "rollover_envelope" ? carryIn : 0) + budgeted - used;
}

/** Share of the month elapsed, in basis points (past months 10000, future 0). */
export function monthPaceBps(month: ISOMonth, today: ISODate): number {
  const current = today.slice(0, 7);
  if (month < current) return 10000;
  if (month > current) return 0;
  const day = Number(today.slice(8, 10));
  return Math.round((day * 10000) / daysInMonth(month));
}

export type PaceStatus = "none" | "under" | "on_track" | "ahead" | "over";

/**
 * Progress state of an expense envelope vs. the day-of-month pace marker:
 * over = more than everything available, ahead = spending faster than the month is passing.
 */
export function paceStatus(used: Cents, allowance: Cents, paceBps: number): PaceStatus {
  if (allowance <= 0) return used > 0 ? "over" : "none";
  if (used > allowance) return "over";
  const usedBps = Math.round((used * 10000) / allowance);
  if (usedBps > paceBps + 500) return "ahead";
  if (used === 0) return "under";
  return "on_track";
}

/**
 * Row status by group kind: only everyday (variable) envelopes are judged against the day-of-month
 * pace; bills and savings land once a month, so they are only "over" when they exceed the plan.
 */
export function rowPaceStatus(kind: CategoryGroupKind, used: Cents, allowance: Cents, paceBps: number): PaceStatus {
  if (kind === "income") return "none";
  if (kind === "variable") return paceStatus(used, allowance, paceBps);
  return paceStatus(used, allowance, 10000);
}

/**
 * Average monthly usage over the `months` months before `month`, or before the current one for a month still to come (it isn't over yet,
 * so it says too little), rounded to whole dollars. Months before the accounts' history
 * (`since`, their first transaction) aren't months without spending, so they don't count; nor does the month it starts in when it
 * starts after its first week, unless that is all there is.
 */
export function trailingAverage(usedByMonth: Map<ISOMonth, Cents>, month: ISOMonth, since: ISODate | null, current: ISOMonth, months = 3): Cents {
  if (!since) return 0;
  const start = since.slice(0, 7);
  const before = month > current ? current : month;
  const counted = Array.from({ length: months }, (_, i) => addMonths(before, -(i + 1))).filter((m) => m >= start);
  if (counted.length > 1 && counted.at(-1) === start && Number(since.slice(8, 10)) > 7) counted.pop();
  if (!counted.length) return 0;
  let total = 0;
  for (const m of counted) total += usedByMonth.get(m) ?? 0;
  return divideCents(Math.max(0, total), counted.length, 100);
}

// -------------------------------------------------------------------------------------------------
// Safe-to-Spend:  Income − Fixed Bills − Savings Goals − Variable Spent
// -------------------------------------------------------------------------------------------------

export interface SafeToSpendInput {
  kind: CategoryGroupKind;
  budgeted: Cents;
  used: Cents;
}

export interface SafeToSpend {
  /** max(budgeted income, income received). */
  incomeCents: Cents;
  /** Σ per fixed-bill category max(budgeted, spent): bills count whether or not they are paid yet. */
  fixedCents: Cents;
  /** Σ per savings category max(budgeted, saved). */
  savingsCents: Cents;
  /** Variable categories + unbudgeted outflows actually spent so far. */
  variableSpentCents: Cents;
  variableBudgetCents: Cents;
  /** income − fixed − savings: what the month leaves for everyday spending. */
  poolCents: Cents;
  safeToSpendCents: Cents;
  /** Remaining days including today (current month), else 0. */
  daysLeft: number;
  perDayCents: Cents | null;
}

export function computeSafeToSpend(
  rows: SafeToSpendInput[],
  unbudgetedOutflowCents: Cents,
  month: ISOMonth,
  today: ISODate,
): SafeToSpend {
  const of = (k: CategoryGroupKind) => rows.filter((r) => r.kind === k);
  const incomeBudget = sumCents(of("income").map((r) => r.budgeted));
  const incomeReceived = sumCents(of("income").map((r) => r.used));
  const incomeCents = Math.max(incomeBudget, incomeReceived);
  const fixedCents = sumCents(of("fixed").map((r) => Math.max(r.budgeted, r.used)));
  const savingsCents = sumCents(of("savings").map((r) => Math.max(r.budgeted, r.used)));
  const variableSpentCents = sumCents(of("variable").map((r) => r.used)) + Math.max(0, unbudgetedOutflowCents);
  const variableBudgetCents = sumCents(of("variable").map((r) => r.budgeted));
  const poolCents = incomeCents - fixedCents - savingsCents;
  const safeToSpendCents = poolCents - variableSpentCents;
  const current = today.slice(0, 7);
  const daysLeft = month === current ? daysInMonth(month) - Number(today.slice(8, 10)) + 1 : month > current ? daysInMonth(month) : 0;
  const perDayCents = daysLeft > 0 ? divideCents(Math.max(0, safeToSpendCents), daysLeft) : null;
  return {
    incomeCents,
    fixedCents,
    savingsCents,
    variableSpentCents,
    variableBudgetCents,
    poolCents,
    safeToSpendCents,
    daysLeft,
    perDayCents,
  };
}

// -------------------------------------------------------------------------------------------------
// Cash flow classification (Overview + Budget)
// -------------------------------------------------------------------------------------------------

export interface FlowTotals {
  incomeCents: Cents;
  expenseCents: Cents;
  savingsCents: Cents;
  /** (income − expenses) / income in bps; null without income. */
  savingsRateBps: number | null;
}

/**
 * Classify a month's line items: income categories (+ uncategorized inflows) are income; fixed,
 * variable and uncategorized outflows (and other members' personal categories) are expenses;
 * savings categories are money set aside, not spending.
 */
export function classifyFlows(items: { kind: CategoryGroupKind | null; inflow: Cents; outflow: Cents }[]): FlowTotals {
  let income = 0;
  let expense = 0;
  let savings = 0;
  for (const it of items) {
    if (it.kind === "income") income += it.inflow + it.outflow;
    else if (it.kind === "savings") savings -= it.inflow + it.outflow;
    else if (it.kind === null) {
      income += it.inflow;
      expense -= it.outflow;
    } else expense -= it.inflow + it.outflow;
  }
  const savingsRateBps = income > 0 ? Math.round(((income - expense) * 10000) / income) : null;
  return { incomeCents: income, expenseCents: expense, savingsCents: savings, savingsRateBps };
}
