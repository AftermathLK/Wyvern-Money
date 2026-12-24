/**
 * Cash-flow forecast (pure, no I/O): where each checking, savings or cash account's balance is
 * headed over the next 30–90 days, one account at a time (money doesn't move between accounts on its
 * own, so a pooled total hides the account that runs dry).
 *
 * What moves a balance: unpaid occurrences of tracked bills and income, repeating payments and
 * deposits found in the history but not tracked ("detected"), payments to credit cards, other
 * repeating transfers, and optionally an everyday-spending rate and a usual-deposits rate for the rest. Bills charged to a card
 * never touch cash directly: they arrive through the card payment. Amounts are integer cents, dates
 * ISO strings; the day a projection starts on is `today`, with the account's current balance.
 */
import { addDays, addMonths, daysInMonth, diffDays, type ISODate } from "@/lib/dates";
import { divideCents, percentBps, sumCents, type Cents } from "@/lib/money";
import { amountMatches, dueAfter, matchWindowDays, merchantKeysRelated, occurrencesBetween, type DetectedPattern, type HistoryTx } from "./recurring";

export const FORECAST_HORIZONS = [30, 60, 90] as const;
export type ForecastHorizon = (typeof FORECAST_HORIZONS)[number];
export const DEFAULT_FORECAST_DAYS: ForecastHorizon = 60;

/** Days of history the everyday-spending rate looks back over. */
export const EVERYDAY_WINDOW_DAYS = 90;
/** Least history before an everyday rate is estimated at all. */
export const EVERYDAY_MIN_DAYS = 30;
/** Single payments this large are one-offs (a car, a tax bill), left out of the everyday rate. */
export const ONE_OFF_CENTS = 100_000;
/** A card still counts as paid from an account when it was paid from there within this many days. */
export const CARD_ACTIVE_DAYS = 60;
/** Fewest irregular deposits in the window before a usual-deposits rate is estimated. */
export const DEPOSITS_MIN_COUNT = 3;
/** The largest deposit is a one-off (a bonus, a tax refund) when it alone is over this share of them. */
export const DEPOSIT_ONE_OFF_BPS = 4000;
/** A card balance above this many months of usual payments is being carried, not paid off at once. */
export const OWED_MAX_TIMES_AVERAGE = 2;

/** Query string that opens the forecast the way low-balance warnings work it out (usual deposits off). */
export const LOW_BALANCE_VIEW = "deposits=0";

export function parseHorizon(v: string | null | undefined): ForecastHorizon {
  const n = Number(v);
  return (FORECAST_HORIZONS as readonly number[]).includes(n) ? (n as ForecastHorizon) : DEFAULT_FORECAST_DAYS;
}

export type ForecastKind = "bill" | "income" | "card" | "transfer" | "refund";
export type ForecastSource = "tracked" | "detected" | "history" | "paystub" | "refund";

export interface ForecastItem {
  accountId: string;
  date: ISODate;
  /** Signed: negative leaves the account. */
  amountCents: Cents;
  label: string;
  kind: ForecastKind;
  /**
   * tracked = a series someone set up; detected = a repeating pattern; history = averaged past payments; paystub = pay
   * planned from the viewer's own paystubs; refund = an expected refund (only when asked for).
   */
  source: ForecastSource;
  /** Was due before today and hasn't come through yet: counted today. */
  late: boolean;
  /** Card payments: the first one is the balance owed when the card is known, then the 3-month average. */
  basis?: "owed" | "average";
  seriesId?: string;
  /** A tracked series with no account, placed on this one (its last payment's account or the busiest checking). */
  assumedAccount?: boolean;
}

/** Something that repeats on an account, for telling one-off spending from the rest. */
export interface RecurringMatcher {
  accountId: string | null;
  merchantKey: string | null;
  payee?: string | null;
  amountCents: Cents;
  amountToleranceBps: number;
}

/** A transaction that a tracked series or a detected pattern accounts for. */
export function isRecurringTx(t: HistoryTx, recurring: RecurringMatcher[]): boolean {
  const payee = t.payee.trim().toLowerCase();
  return recurring.some(
    (r) =>
      (!r.accountId || r.accountId === t.accountId) &&
      (merchantKeysRelated(r.merchantKey, t.merchantKey) || (!!r.payee && r.payee.trim().toLowerCase() === payee)) &&
      amountMatches(r.amountCents, t.amountCents, Math.max(r.amountToleranceBps, 1000)),
  );
}

/**
 * The dates a detected pattern should come through between today and `end`, on its own schedule, after it was last seen.
 * One that was due a few days ago (within its matching window) and hasn't shown up is counted today;
 * one later than that is taken as skipped.
 */
export function scheduleFromLast(
  { frequency, anchorDate, lastDate }: Pick<DetectedPattern, "frequency" | "anchorDate" | "lastDate">,
  today: ISODate,
  end: ISODate,
): { date: ISODate; late: boolean }[] {
  const since = addDays(today, -matchWindowDays(frequency));
  return occurrencesBetween(frequency, anchorDate, dueAfter(frequency, lastDate), end)
    .filter((d) => d >= since)
    .map((d) => (d < today ? { date: today, late: true } : { date: d, late: false }));
}

/**
 * The usual day of the month: the median, with the month as a circle, so the 30th, the 31st and the 1st are neighbors. The
 * circle is cut open at the widest stretch no payment falls in.
 */
export function usualDay(days: number[]): number {
  const s = [...days].sort((a, b) => a - b);
  let cut = 0;
  let widest = s[0] + 31 - s[s.length - 1];
  for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] > widest) [cut, widest] = [i, s[i] - s[i - 1]];
  const open = [...s.slice(cut), ...s.slice(0, cut).map((d) => d + 31)];
  const mid = Math.floor(open.length / 2);
  const middle = open.length % 2 ? open[mid] : Math.round((open[mid - 1] + open[mid]) / 2);
  return middle > 31 ? middle - 31 : middle;
}

function onDay(month: string, day: number): ISODate {
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
}

export interface CardPaymentInput {
  /** This account's payments to one card (negative amounts), any age; only recent ones are read. */
  payments: { date: ISODate; amountCents: Cents }[];
  /** This account's part of the card's current balance owed (≥ 0), or null when unknown. */
  owedCents: Cents | null;
  today: ISODate;
  end: ISODate;
}

/**
 * Upcoming payments from one account to one card. Each payment belongs to the month whose usual day
 * (`usualDay` of recent payments) is nearest, so an early or late one still covers its own cycle;
 * planning starts with the cycle after the last one paid. A cycle's day a few days back with no payment
 * yet is counted today; one further back is taken as skipped. Amounts are the monthly average of the
 * last three cycles (fewer when the card is newer here; a cycle with no payment counts as zero), except
 * the first, which is the balance owed when it's known and in line with what is usually paid (at most
 * twice the average): a balance far above that is being carried, not paid off next month. A card not
 * paid from here in 60 days is no longer planned.
 */
export function planCardPayments({ payments, owedCents, today, end }: CardPaymentInput): {
  date: ISODate;
  amountCents: Cents;
  late: boolean;
  basis: "owed" | "average";
}[] {
  const recent = payments.filter((p) => p.amountCents < 0 && p.date <= today && p.date > addDays(today, -120));
  if (!recent.length) return [];
  const last = recent.map((p) => p.date).sort().at(-1)!;
  if (diffDays(today, last) > CARD_ACTIVE_DAYS) return [];
  const day = usualDay(recent.map((p) => Number(p.date.slice(8, 10))));
  const cycleOf = (date: ISODate) => {
    const m = date.slice(0, 7);
    return [addMonths(m, -1), m, addMonths(m, 1)].reduce((best, c) =>
      Math.abs(diffDays(date, onDay(c, day))) < Math.abs(diffDays(date, onDay(best, day))) ? c : best,
    );
  };
  const cycles = recent.map((p) => ({ cycle: cycleOf(p.date), amountCents: p.amountCents }));
  const lastCycle = cycles.map((c) => c.cycle).sort().at(-1)!;
  const firstCycle = [cycles.map((c) => c.cycle).sort()[0], addMonths(lastCycle, -2)].sort().at(-1)!;
  const months = monthIndex(lastCycle) - monthIndex(firstCycle) + 1;
  const average = -divideCents(sumCents(cycles.filter((c) => c.cycle >= firstCycle).map((c) => c.amountCents)), months);

  const dates: { date: ISODate; late: boolean }[] = [];
  for (let m = addMonths(lastCycle, 1), guard = 0; guard < 30; m = addMonths(m, 1), guard++) {
    const date = onDay(m, day);
    if (date > end) break;
    if (date >= today) dates.push({ date, late: false });
    else if (diffDays(today, date) <= 5) dates.push({ date: today, late: true });
  }

  const out: { date: ISODate; amountCents: Cents; late: boolean; basis: "owed" | "average" }[] = [];
  const useOwed = owedCents !== null && (average <= 0 || owedCents <= average * OWED_MAX_TIMES_AVERAGE);
  dates.forEach((d, i) => {
    const owed = i === 0 && useOwed;
    const amount = owed ? Math.max(0, owedCents) : average;
    if (amount > 0) out.push({ ...d, amountCents: -amount, basis: owed ? "owed" : "average" });
  });
  return out;
}

function monthIndex(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return y * 12 + m - 1;
}

export interface EverydayRate {
  /** Spending (≤ 0) or deposits (≥ 0) over `days` days. */
  totalCents: Cents;
  days: number;
  /** One-offs left out of it. */
  leftOut: number;
}

/** The window a rate is taken over: the last 90 days, or since the account's history starts. */
function rateWindow(firstDate: ISODate | null, today: ISODate): { from: ISODate; days: number } | null {
  if (!firstDate) return null;
  const from = [addDays(today, -EVERYDAY_WINDOW_DAYS), firstDate].sort().at(-1)!;
  const days = diffDays(today, from);
  return days < EVERYDAY_MIN_DAYS ? null : { from, days };
}

/**
 * The account's everyday spending: what left it over the last 90 days (or since its history starts,
 * at least 30 days) that no tracked series, detected pattern or transfer accounts for, leaving out
 * one-offs of $1,000 or more. Null when the account has too little history to tell.
 */
export function everydayRate(
  history: HistoryTx[],
  recurring: RecurringMatcher[],
  firstDate: ISODate | null,
  today: ISODate,
): EverydayRate | null {
  const window = rateWindow(firstDate, today);
  if (!window) return null;
  const { from, days } = window;
  let leftOut = 0;
  const kept: Cents[] = [];
  for (const t of history) {
    if (t.amountCents >= 0 || t.isTransfer || t.date <= from || t.date > today) continue;
    if (isRecurringTx(t, recurring)) continue;
    if (-t.amountCents >= ONE_OFF_CENTS) {
      leftOut++;
      continue;
    }
    kept.push(t.amountCents);
  }
  return { totalCents: sumCents(kept), days, leftOut };
}

/**
 * The account's usual deposits: what came into it over the same window that no tracked series or
 * detected pattern accounts for and that isn't a transfer (money that arrives at no set time or
 * amount: side income, reimbursements, a paycheck that varies too much to detect). Irregular income is
 * often large, so there is no fixed one-off amount: only the single largest deposit is left out, and
 * only when it alone is over 40% of them. Null with fewer than three such deposits or too little history.
 */
export function usualDepositsRate(
  history: HistoryTx[],
  recurring: RecurringMatcher[],
  firstDate: ISODate | null,
  today: ISODate,
): EverydayRate | null {
  const window = rateWindow(firstDate, today);
  if (!window) return null;
  const { from, days } = window;
  const kept = history
    .filter((t) => t.amountCents > 0 && !t.isTransfer && t.date > from && t.date <= today && !isRecurringTx(t, recurring))
    .map((t) => t.amountCents)
    .sort((a, b) => b - a);
  if (kept.length < DEPOSITS_MIN_COUNT) return null;
  const total = sumCents(kept);
  const oneOff = percentBps(kept[0], total) > DEPOSIT_ONE_OFF_BPS;
  return { totalCents: oneOff ? total - kept[0] : total, days, leftOut: oneOff ? 1 : 0 };
}

export interface DailyBalance {
  date: ISODate;
  /** End-of-day balance. */
  balanceCents: Cents;
}

export interface Projection {
  startCents: Cents;
  endCents: Cents;
  lowCents: Cents;
  lowDate: ISODate;
  /** today … today + horizon, one point a day. */
  days: DailyBalance[];
  /** Items inside the horizon, by date (outflows first on a day). */
  items: ForecastItem[];
  inCents: Cents;
  outCents: Cents;
  /** Everyday spending over the horizon (≤ 0); 0 without a rate. */
  everydayCents: Cents;
  /** Usual deposits over the horizon (≥ 0); 0 without a rate. */
  depositsCents: Cents;
}

/** Days apart the two sides of one transfer may be planned. */
const TRANSFER_GAP_DAYS = 5;

/** What moves between the accounts shown: transfers planned out of one that come into another, to the cent, about then. */
export function movedBetween(items: readonly ForecastItem[]): Cents {
  const into = items.filter((i) => i.kind === "transfer" && i.amountCents > 0);
  let moved = 0;
  for (const out of items) {
    if (out.kind !== "transfer" || out.amountCents >= 0) continue;
    const gap = (i: ForecastItem) => Math.abs(diffDays(i.date, out.date));
    const side = into.filter((i) => i.accountId !== out.accountId && i.amountCents === -out.amountCents && gap(i) <= TRANSFER_GAP_DAYS).sort((a, b) => gap(a) - gap(b))[0];
    if (!side) continue;
    into.splice(into.indexOf(side), 1);
    moved += side.amountCents;
  }
  return moved;
}

/**
 * Day-by-day balance: the current balance, then each day's items, with the everyday-spending and
 * usual-deposits rates spread evenly from tomorrow (to the cent: day k carries total·k/days − total·(k−1)/days, so nothing is
 * lost to rounding). Items dated before today count today.
 */
export function projectBalance({
  startCents,
  items,
  everyday,
  deposits = null,
  today,
  horizonDays,
}: {
  startCents: Cents;
  items: ForecastItem[];
  everyday: EverydayRate | null;
  deposits?: EverydayRate | null;
  today: ISODate;
  horizonDays: number;
}): Projection {
  const end = addDays(today, horizonDays);
  const inside = items
    .map((i) => (i.date < today ? { ...i, date: today } : i))
    .filter((i) => i.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents || a.label.localeCompare(b.label));
  const byDate = new Map<ISODate, Cents[]>();
  for (const i of inside) byDate.set(i.date, [...(byDate.get(i.date) ?? []), i.amountCents]);
  const spread = (rate: EverydayRate | null) => (k: number) => (rate && rate.totalCents ? divideCents(rate.totalCents * k, rate.days) : 0);
  const spent = spread(everyday);
  const got = spread(deposits);

  const days: DailyBalance[] = [];
  let balance = startCents;
  for (let k = 0; k <= horizonDays; k++) {
    const date = addDays(today, k);
    const rates = k > 0 ? spent(k) - spent(k - 1) + got(k) - got(k - 1) : 0;
    balance = sumCents([balance, ...(byDate.get(date) ?? []), rates]);
    days.push({ date, balanceCents: balance });
  }
  let low = days[0];
  for (const d of days) if (d.balanceCents < low.balanceCents) low = d;
  return {
    startCents,
    endCents: balance,
    lowCents: low.balanceCents,
    lowDate: low.date,
    days,
    items: inside,
    inCents: sumCents(inside.filter((i) => i.amountCents > 0).map((i) => i.amountCents)),
    outCents: sumCents(inside.filter((i) => i.amountCents < 0).map((i) => i.amountCents)),
    everydayCents: spent(horizonDays),
    depositsCents: got(horizonDays),
  };
}

export interface LowBalanceWarning {
  /** First day the balance ends below the threshold (or below zero, for an overdraft). */
  date: ISODate;
  balanceCents: Cents;
  /** Lowest point within the lookahead. */
  lowCents: Cents;
  lowDate: ISODate;
  /** It goes below zero within the lookahead. */
  overdraft: boolean;
}

/**
 * A warning worth sending: the balance is at or above the threshold now and is projected to end a
 * day below it within `lookaheadDays`; or it is below the threshold but not overdrawn now and is
 * projected to go below zero. An account already below its line gets no repeated warning for that.
 */
export function lowBalanceWarning(p: Projection, thresholdCents: Cents, lookaheadDays: number): LowBalanceWarning | null {
  if (!p.days.length) return null;
  const limit = addDays(p.days[0].date, lookaheadDays);
  const ahead = p.days.filter((d) => d.date <= limit);
  const line = p.startCents >= thresholdCents ? thresholdCents : p.startCents >= 0 ? 0 : null;
  if (line === null) return null;
  const hit = ahead.find((d) => d.balanceCents < line);
  if (!hit) return null;
  let low = ahead[0];
  for (const d of ahead) if (d.balanceCents < low.balanceCents) low = d;
  return { date: hit.date, balanceCents: hit.balanceCents, lowCents: low.balanceCents, lowDate: low.date, overdraft: low.balanceCents < 0 };
}

/** How an account fares over the whole horizon, for the accounts table. */
export function forecastStatus(p: Projection, thresholdCents: Cents): "ok" | "low" | "overdraft" {
  if (p.lowCents < 0) return "overdraft";
  return p.lowCents < thresholdCents ? "low" : "ok";
}
