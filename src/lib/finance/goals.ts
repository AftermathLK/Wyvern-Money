/**
 * Goals & sinking funds math (plain module: browser + server, so the goal form can show what a target
 * needs as you type). Integer cents throughout.
 *
 * A goal is "ready by the start of" its target month: the months left to put money in are this month up
 * to the month before it (8 for an August target in December). A sinking fund repeats: once its month
 * has passed, the next target is `repeatMonths` later.
 */
import type { AccountClass, GoalTracking } from "@/lib/db/schema";
import { addMonths, type ISOMonth } from "@/lib/dates";
import { rolloverCarryIn, type MonthAmounts } from "@/lib/finance/budget";
import { divideCents, percentBps, sumCents, type Cents } from "@/lib/money";

/** Short enough for three side by side on a phone. */
export const GOAL_TRACKING_LABELS: Record<GoalTracking, string> = {
  accounts: "Accounts",
  category: "Budget",
  manual: "By hand",
};

/** Accounts a goal can follow: money you have, not debt (the debt planner covers payoff). */
export const GOAL_ACCOUNT_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>([
  "checking",
  "savings",
  "cash",
  "investment",
  "retirement",
  "other_asset",
]);

export const REPEAT_CHOICES = [
  { months: 12, label: "Every year" },
  { months: 6, label: "Every 6 months" },
  { months: 3, label: "Every 3 months" },
  { months: 24, label: "Every 2 years" },
] as const;

export function repeatLabel(months: number | null | undefined): string | null {
  if (!months) return null;
  return REPEAT_CHOICES.find((c) => c.months === months)?.label ?? `Every ${months} months`;
}

export const GOAL_NAME_MAX = 80;
/** $1 billion. */
export const GOAL_AMOUNT_MAX = 100_000_000_000;
export const GOAL_ACCOUNTS_MAX = 20;
/** Projections stop at 100 years: slower than that reads as "not getting there". */
const MAX_PROJECTION_MONTHS = 1200;

/**
 * b − a in months ("2026-12" → "2027-08" = 8). Read by the dash, not by position: a finish thousands of years
 * off has a five-digit year ("12036-12"), which once read as garbage and slipped past the 100-year cap.
 */
export function monthsBetween(a: ISOMonth, b: ISOMonth): number {
  const idx = (m: ISOMonth) => {
    const [y, mo] = m.split("-").map(Number);
    return y * 12 + mo;
  };
  return idx(b) - idx(a);
}

/** The target month in effect: a repeating goal's next one once the stored month has passed. */
export function effectiveTargetMonth(target: ISOMonth | null, repeatMonths: number | null | undefined, thisMonth: ISOMonth): ISOMonth | null {
  if (!target) return null;
  if (!repeatMonths || repeatMonths <= 0 || target >= thisMonth) return target;
  const steps = Math.ceil(monthsBetween(target, thisMonth) / repeatMonths);
  return addMonths(target, steps * repeatMonths);
}

/** a / b rounded up, for positive cents and a positive whole divisor. */
function ceilDiv(a: Cents, b: number): Cents {
  return Number((BigInt(a) + BigInt(b) - 1n) / BigInt(b));
}

/**
 * What to put in each month to be ready by the target: the rest spread over the months left, rounded
 * up to the cent so the last month never falls short. 0 when reached; null when no month is left.
 */
export function neededMonthly(remaining: Cents, monthsLeft: number): Cents | null {
  if (remaining <= 0) return 0;
  if (monthsLeft <= 0) return null;
  return ceilDiv(remaining, monthsLeft);
}

/** A goal's amount at the end of a month (the current month: today); null before it was tracked. */
export interface GoalPoint {
  month: ISOMonth;
  cents: Cents | null;
}

export interface Pace {
  /** Average change a month (negative when it shrank). */
  cents: Cents;
  /** Whole months it was measured over (1–3). */
  months: number;
}

/**
 * The average monthly change over the last complete months (up to `window`): from the end of the
 * earliest known month in the window to the end of last month. The current month is left out, so a
 * deposit that just landed doesn't swing it. Null without two known month ends.
 */
export function monthlyPace(points: GoalPoint[], thisMonth: ISOMonth, window = 3): Pace | null {
  const at = new Map(points.map((p) => [p.month, p.cents]));
  const last = addMonths(thisMonth, -1);
  const end = at.get(last);
  if (end == null) return null;
  for (let back = window; back >= 1; back--) {
    const start = at.get(addMonths(last, -back));
    if (start != null) return { cents: divideCents(end - start, back), months: back };
  }
  return null;
}

/** Money planned for a goal in one month (part of a bonus). */
export interface PlannedMoney {
  month: ISOMonth;
  cents: Cents;
}

/**
 * The month a goal is ready by when `perMonth` goes in each month from this one, plus what's planned for
 * single months: this month when it is already reached; null when nothing goes in (or it would take
 * over 100 years).
 */
export function finishMonth(remaining: Cents, perMonth: Cents | null | undefined, thisMonth: ISOMonth, planned: readonly PlannedMoney[] = []): ISOMonth | null {
  if (remaining <= 0) return thisMonth;
  const each = perMonth ?? 0;
  const ahead = planned.filter((p) => p.month >= thisMonth && p.cents > 0).sort((a, b) => a.month.localeCompare(b.month));
  let left = remaining;
  // Up to each planned amount, then past the last one, at the same amount a month.
  let month = thisMonth;
  for (const p of ahead) {
    const months = monthsBetween(month, p.month);
    if (each > 0 && ceilDiv(left, each) <= months) break;
    left -= each * months;
    month = p.month;
    // Both land in that month.
    left -= p.cents;
    if (left - each <= 0) return within(thisMonth, addMonths(p.month, 1));
  }
  if (each <= 0) return null;
  return within(thisMonth, addMonths(month, ceilDiv(left, each)));
}

/** A finish month, unless it's over 100 years off. */
function within(thisMonth: ISOMonth, month: ISOMonth): ISOMonth | null {
  return monthsBetween(thisMonth, month) > MAX_PROJECTION_MONTHS ? null : month;
}

/**
 * reached: at or over the target. due: the target month has come (or passed) and it isn't reached.
 * on_track / behind: ready by the target month at the measured pace (else the planned amount), or not.
 * open: no target month. unknown: a target month but neither a pace nor a plan to judge by.
 */
export type GoalStatus = "reached" | "on_track" | "behind" | "due" | "open" | "unknown";

export interface GoalInput {
  targetCents: Cents;
  currentCents: Cents;
  /** Stored target month, if any (YYYY-MM). */
  targetMonth: ISOMonth | null;
  repeatMonths: number | null;
  monthlyCents: Cents | null;
  points: GoalPoint[];
  /** Money planned for single months, this one on (the viewer's own bonuses). */
  planned?: readonly PlannedMoney[];
}

export interface GoalSummary {
  remainingCents: Cents;
  /** 0–10000 for the progress bar. */
  progressBps: number;
  /** The target month in effect (a repeating goal's next one). */
  targetMonth: ISOMonth | null;
  /** Months left to put money in before the target month (negative = past it). */
  monthsLeft: number | null;
  /** To put in each month, on top of what's planned for single months. */
  neededCents: Cents | null;
  pace: Pace | null;
  paceFinish: ISOMonth | null;
  planFinish: ISOMonth | null;
  /** With the planned money alone; null when it isn't enough. */
  plannedFinish: ISOMonth | null;
  status: GoalStatus;
}

export function summarizeGoal(g: GoalInput, thisMonth: ISOMonth): GoalSummary {
  const remainingCents = Math.max(0, g.targetCents - g.currentCents);
  const progressBps = g.targetCents > 0 ? Math.max(0, Math.min(10000, percentBps(g.currentCents, g.targetCents))) : 0;
  const targetMonth = effectiveTargetMonth(g.targetMonth, g.repeatMonths, thisMonth);
  const monthsLeft = targetMonth ? monthsBetween(thisMonth, targetMonth) : null;
  const planned = g.planned ?? [];
  // Ready by the start of the month: what comes in during it is too late.
  const inTime = targetMonth ? sumCents(planned.filter((p) => p.month >= thisMonth && p.month < targetMonth).map((p) => p.cents)) : 0;
  const neededCents = monthsLeft == null ? null : neededMonthly(remainingCents - inTime, monthsLeft);
  const pace = monthlyPace(g.points, thisMonth);
  const paceFinish = pace ? finishMonth(remainingCents, pace.cents, thisMonth, planned) : null;
  const planFinish = g.monthlyCents ? finishMonth(remainingCents, g.monthlyCents, thisMonth, planned) : null;
  const plannedFinish = planned.length ? finishMonth(remainingCents, 0, thisMonth, planned) : null;

  let status: GoalStatus;
  if (remainingCents === 0) status = "reached";
  else if (!targetMonth || monthsLeft == null) status = "open";
  else if (monthsLeft <= 0) status = "due";
  else if (!pace && !g.monthlyCents && !planned.length) status = "unknown";
  else {
    // The measured pace is what is really happening; a typed plan stands in until there is one.
    const finish = pace ? paceFinish : g.monthlyCents ? planFinish : plannedFinish;
    status = finish && finish <= targetMonth ? "on_track" : "behind";
  }
  return { remainingCents, progressBps, targetMonth, monthsLeft, neededCents, pace, paceFinish, planFinish, plannedFinish, status };
}

/**
 * Month-end balances of a budget envelope (an expense category whose budget rolls over): budgeted
 * minus spent since its first budgeted month, the Budget page's "available" at each month's end.
 */
export function envelopePoints(history: MonthAmounts[], months: ISOMonth[]): GoalPoint[] {
  return months.map((m) => ({ month: m, cents: rolloverCarryIn(history, addMonths(m, 1)) }));
}

/** The last `count` months ending with `thisMonth`, oldest first. */
export function monthRange(thisMonth: ISOMonth, count: number): ISOMonth[] {
  return Array.from({ length: count }, (_, i) => addMonths(thisMonth, i - count + 1));
}
