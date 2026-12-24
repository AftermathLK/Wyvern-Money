/**
 * Recurring bills (pure, no I/O): schedule projection for each frequency, pattern detection over
 * transaction history, payment matching for the calendar, and monthly-cost normalization.
 * Dates are ISO strings; amounts are integer cents (bills negative).
 */
import type { RecurringFrequency } from "@/lib/db/schema";
import { addDays, addMonths, daysInMonth, diffDays, type ISODate } from "@/lib/dates";
import { divideCents, type Cents } from "@/lib/money";
import { twiceAMonth, twoWeeksOrTwiceAMonth, type Cadence } from "./cadence";
import { priceLevels } from "./price-levels";

export const FREQUENCY_LABEL: Record<RecurringFrequency, string> = {
  weekly: "Weekly",
  biweekly: "Every 2 weeks",
  semimonthly: "Twice a month",
  monthly: "Monthly",
  quarterly: "Quarterly",
  semiannual: "Every 6 months",
  annual: "Yearly",
};

/** Nominal days between occurrences and the tolerance used for detection/matching. */
const NOMINAL: Record<RecurringFrequency, { days: number; tolerance: number }> = {
  weekly: { days: 7, tolerance: 2 },
  biweekly: { days: 14, tolerance: 3 },
  semimonthly: { days: 15, tolerance: 4 },
  monthly: { days: 30, tolerance: 5 },
  quarterly: { days: 91, tolerance: 10 },
  semiannual: { days: 182, tolerance: 15 },
  annual: { days: 365, tolerance: 20 },
};

const MONTH_STEP: Partial<Record<RecurringFrequency, number>> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

function withDay(month: string, day: number): ISODate {
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, "0")}`;
}

/** Days within which a transaction counts as paying a given occurrence. */
export function matchWindowDays(frequency: RecurringFrequency): number {
  return frequency === "weekly" ? 2 : frequency === "biweekly" || frequency === "semimonthly" ? 3 : 5;
}

/**
 * Every occurrence of a schedule between `from` and `to` (inclusive). Month-based frequencies keep
 * the anchor's day-of-month (clamped to short months); twice a month falls on the two days `twiceAMonth` gives.
 */
export function occurrencesBetween(frequency: RecurringFrequency, anchor: ISODate, from: ISODate, to: ISODate): ISODate[] {
  if (to < from) return [];
  const out: ISODate[] = [];
  const step = MONTH_STEP[frequency];
  if (step) {
    const day = Number(anchor.slice(8, 10));
    const anchorMonth = anchor.slice(0, 7);
    const monthsFromAnchor = (m: string) => {
      const [ay, am] = anchorMonth.split("-").map(Number);
      const [y, mm] = m.split("-").map(Number);
      return (y - ay) * 12 + (mm - am);
    };
    let k = Math.floor(monthsFromAnchor(from.slice(0, 7)) / step) - 1;
    for (let guard = 0; guard < 500; guard++, k++) {
      const d = withDay(addMonths(anchorMonth, k * step), day);
      if (d > to) break;
      if (d >= from) out.push(d);
    }
    return out;
  }
  if (frequency === "semimonthly") {
    const days = twiceAMonth(Number(anchor.slice(8, 10)));
    let m = from.slice(0, 7);
    for (let guard = 0; guard < 500 && `${m}-01` <= to; guard++, m = addMonths(m, 1)) {
      for (const d of days.map((day) => withDay(m, day))) if (d >= from && d <= to) out.push(d);
    }
    return out;
  }
  const every = frequency === "weekly" ? 7 : 14;
  const offset = diffDays(from, anchor);
  let d = addDays(anchor, Math.ceil(offset / every) * every);
  for (let guard = 0; guard < 2000 && d <= to; guard++, d = addDays(d, every)) if (d >= from) out.push(d);
  return out;
}

/**
 * Whether a series last charged on `lastDate` still runs on `today`: not more than one and a half
 * periods (plus the period's tolerance) since. Detection drops patterns past this; the audit calls
 * them stopped.
 */
export function stillRunning(frequency: RecurringFrequency, lastDate: ISODate, today: ISODate): boolean {
  const { days, tolerance } = NOMINAL[frequency];
  return diffDays(today, lastDate) <= days * 1.5 + tolerance;
}

/** First occurrence on or after `date`. */
export function nextOccurrence(frequency: RecurringFrequency, anchor: ISODate, date: ISODate): ISODate {
  const horizon = addDays(date, NOMINAL[frequency].days * 2 + 31);
  return occurrencesBetween(frequency, anchor, date, horizon)[0] ?? horizon;
}

/**
 * The payment to count a month-based schedule from: the last one, unless it came on the last day of a month too short for the day the
 * ones before it came on (February 28 after January 30 means the 30th, June 30 after May 31 the 31st).
 */
export function monthlyAnchor(dates: readonly ISODate[]): ISODate {
  const last = dates[dates.length - 1];
  const dayOf = (d: ISODate) => Number(d.slice(8, 10));
  if (dayOf(last) !== daysInMonth(last.slice(0, 7))) return last;
  const before = dates.slice(-4, -1).reverse();
  const fits = (day: number) => before.filter((d) => dayOf(d) === Math.min(day, daysInMonth(d.slice(0, 7)))).length;
  return before.filter((d) => dayOf(d) > dayOf(last)).sort((a, b) => fits(dayOf(b)) - fits(dayOf(a)))[0] ?? last;
}

/**
 * The day to count the next occurrence from, after one that came on `lastDate`. Every week or two and twice a month, the
 * payment may have come a few days before its day (a Friday for a Sunday the 1st): that day is not due again.
 */
export function dueAfter(frequency: RecurringFrequency, lastDate: ISODate): ISODate {
  return addDays(lastDate, MONTH_STEP[frequency] ? 1 : matchWindowDays(frequency) + 1);
}

/** What a series' occurrences depend on. */
export interface SeriesSchedule {
  frequency: RecurringFrequency;
  anchorDate: ISODate;
  startsOn: ISODate | null;
  isAutoDetected: boolean;
}

/** The day a series counts from: its own start, else its anchor. A found one reaches back before its anchor (null). */
export function seriesStart(s: SeriesSchedule): ISODate | null {
  return s.startsOn ?? (s.isAutoDetected ? null : s.anchorDate);
}

/** A series' occurrences between two days, none before the day it counts from. */
export function seriesOccurrences(s: SeriesSchedule, from: ISODate, to: ISODate): ISODate[] {
  const start = seriesStart(s);
  return occurrencesBetween(s.frequency, s.anchorDate, start && start > from ? start : from, to);
}

/** The day of the month a due date stands for: 31 when a schedule on the 31st falls on February 28. */
function dayMeant(s: SeriesSchedule, due: ISODate): number {
  const day = Number(due.slice(8, 10));
  if (day < daysInMonth(due.slice(0, 7))) return day;
  const anchorDay = Number(s.anchorDate.slice(8, 10));
  if (MONTH_STEP[s.frequency]) return Math.max(day, anchorDay);
  if (s.frequency === "semimonthly") return Math.max(day, twiceAMonth(anchorDay)[1]);
  return day;
}

/** An anchor whose schedule falls on `due` and keeps `day` in the longer months; `due` itself when no month has it. */
function anchorFor(frequency: RecurringFrequency, due: ISODate, day: number): ISODate {
  const step = frequency === "semimonthly" ? 1 : MONTH_STEP[frequency];
  if (!step) return due;
  for (let k = 0; k <= 12; k += step) {
    const month = addMonths(due.slice(0, 7), k);
    if (daysInMonth(month) >= day) return withDay(month, day);
  }
  return due;
}

/**
 * The schedule an edit leaves. The form shows the next due date, which a short month may have cut (the 31st shown as
 * February 28), so a date nobody changed never becomes the schedule's new day.
 * - `dueKept`: the person left the date as it was shown. Another date starts the schedule over from there.
 * - `paymentsKept`: amount, payee and account are as before, so past payments still match and nothing changes. Else it
 *   counts from the next due date: a payment made at the old price must not show as unpaid.
 */
export function editedSchedule(
  current: SeriesSchedule,
  next: { frequency: RecurringFrequency; dueDate: ISODate; dueKept: boolean; paymentsKept: boolean },
): SeriesSchedule {
  const { frequency, dueDate } = next;
  if (!next.dueKept) return { frequency, anchorDate: dueDate, startsOn: null, isAutoDetected: false };
  if (frequency === current.frequency) return next.paymentsKept ? pickSchedule(current) : { ...pickSchedule(current), startsOn: dueDate };
  return { frequency, anchorDate: anchorFor(frequency, dueDate, dayMeant(current, dueDate)), startsOn: dueDate, isAutoDetected: false };
}

const pickSchedule = ({ frequency, anchorDate, startsOn, isAutoDetected }: SeriesSchedule): SeriesSchedule => ({
  frequency,
  anchorDate,
  startsOn,
  isAutoDetected,
});

/** Average monthly cost of a series (signed), e.g. weekly × 52 / 12. */
export function monthlyEquivalent(frequency: RecurringFrequency, amount: Cents): Cents {
  switch (frequency) {
    case "weekly":
      return divideCents(amount * 52, 12);
    case "biweekly":
      return divideCents(amount * 26, 12);
    case "semimonthly":
      return amount * 2;
    case "monthly":
      return amount;
    case "quarterly":
      return divideCents(amount, 3);
    case "semiannual":
      return divideCents(amount, 6);
    case "annual":
      return divideCents(amount, 12);
  }
}

function compactKey(k: string): string {
  return k.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
}

/**
 * Merchant keys that name the same payee: equal, one a word-prefix of the other ("comcast" /
 * "comcast xfinity"), or the same once "&"→"and" and spaces are dropped ("pg&e" / "pgande web
 * online payment"). The shorter side needs 4+ characters so generic words don't match everything.
 */
export function merchantKeysRelated(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.startsWith(`${short} `)) return short.length >= 4;
  const cs = compactKey(short);
  return cs.length >= 4 && compactKey(long).startsWith(cs);
}

/** Amount tolerance check (bps of the expected absolute amount, at least $1). */
export function amountMatches(expected: Cents, actual: Cents, toleranceBps: number): boolean {
  if (Math.sign(expected) !== Math.sign(actual) && expected !== 0) return false;
  const e = Math.abs(expected);
  const allowed = Math.max(100, Math.round((e * toleranceBps) / 10000));
  return Math.abs(Math.abs(actual) - e) <= allowed;
}

// -------------------------------------------------------------------------------------------------
// Detection
// -------------------------------------------------------------------------------------------------

export interface HistoryTx {
  id: string;
  date: ISODate;
  amountCents: Cents;
  accountId: string;
  merchantKey: string | null;
  payee: string;
  categoryId: string | null;
  /** Transfers can pay a tracked bill (e.g. a mortgage) but never seed a detection. */
  isTransfer?: boolean;
}

export interface DetectedPattern {
  accountId: string;
  merchantKey: string;
  payee: string;
  categoryId: string | null;
  frequency: RecurringFrequency;
  /** Typical signed amount (median). */
  amountCents: Cents;
  amountToleranceBps: number;
  variableAmount: boolean;
  occurrences: number;
  firstDate: ISODate;
  lastDate: ISODate;
  /** The day the schedule counts from: the last date may be one a weekend, a holiday or a short month moved. */
  anchorDate: ISODate;
  nextDueDate: ISODate;
  /** 0–100 */
  confidence: number;
  isSubscription: boolean;
}

const SUBSCRIPTION_HINTS =
  /netflix|spotify|hulu|disney|hbo|\bmax\b|youtube|apple|icloud|google|amazon prime|prime video|audible|kindle|adobe|microsoft|office|dropbox|patreon|substack|nytimes|new york times|washington post|washpost|wsj|economist|peacock|paramount|crunchyroll|sling|fubo|philo|sirius|pandora|tidal|xbox|playstation|nintendo|steam|twitch|discord|github|openai|chatgpt|claude|anthropic|notion|evernote|canva|grammarly|1password|lastpass|bitwarden|nordvpn|expressvpn|backblaze|duolingo|masterclass|coursera|skillshare|linkedin|ancestry|scribd|headspace|calm|peloton|strava|fitness|\bgym\b|onlyfans|hellofresh|subscri|membership/i;

/** A payee or merchant key that names a known subscription service (or says "subscription"). */
export function looksLikeSubscription(payee: string, merchantKey?: string | null): boolean {
  return SUBSCRIPTION_HINTS.test(payee) || (!!merchantKey && SUBSCRIPTION_HINTS.test(merchantKey));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

function classify(intervals: number[]): Exclude<RecurringFrequency, "biweekly" | "semimonthly"> | "two weeks" | null {
  const m = median(intervals);
  if (m >= 5 && m <= 9) return "weekly";
  if (m >= 12 && m <= 17) return "two weeks";
  if (m >= 26 && m <= 35) return "monthly";
  if (m >= 80 && m <= 100) return "quarterly";
  if (m >= 170 && m <= 195) return "semiannual";
  if (m >= 350 && m <= 380) return "annual";
  return null;
}

/**
 * Find recurring payments and deposits (bills, paychecks): same account + normalized merchant +
 * direction, a stable interval (weekly … annual), and a stable amount. Requires 3+ occurrences (2 for
 * yearly), still active as of `today`. Variable amounts (utilities, hourly pay) are accepted with a
 * wider tolerance. A merchant's refunds never mix with its bills: each direction is its own group.
 */
export function detectRecurring(history: HistoryTx[], today: ISODate): DetectedPattern[] {
  const groups = new Map<string, HistoryTx[]>();
  for (const t of history) {
    if (t.amountCents === 0 || !t.merchantKey || t.isTransfer) continue;
    const key = `${t.accountId}|${t.merchantKey}|${t.amountCents < 0 ? "out" : "in"}`;
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }

  const found: DetectedPattern[] = [];
  for (const list of groups.values()) {
    // Collapse same-day duplicates (e.g. a charge split in two) into one occurrence.
    const byDate = new Map<ISODate, HistoryTx[]>();
    for (const t of list) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t]);
    const dates = [...byDate.keys()].sort();
    if (dates.length < 2) continue;
    const amounts = dates.map((d) => byDate.get(d)!.reduce((s, t) => s + t.amountCents, 0));
    const intervals = dates.slice(1).map((d, i) => diffDays(d, dates[i]));
    const about = classify(intervals);
    if (!about) continue;
    const cadence: Cadence | null = about === "two weeks" ? twoWeeksOrTwiceAMonth(dates) : null;
    const frequency = cadence ? cadence.frequency : (about as RecurringFrequency);
    const minCount = frequency === "annual" || frequency === "semiannual" ? 2 : 3;
    if (dates.length < minCount) continue;

    const { days, tolerance } = NOMINAL[frequency];
    const regular = intervals.filter((iv) =>
      frequency === "semimonthly" ? iv >= 10 && iv <= 20 : Math.abs(iv - days) <= tolerance || (frequency === "monthly" && iv >= 27 && iv <= 34),
    ).length;
    const regularity = regular / intervals.length;
    if (regularity < 0.7) continue;

    const lastDate = dates[dates.length - 1];
    if (!stillRunning(frequency, lastDate, today)) continue;

    // A price that holds and changes now and then (a subscription that went up, a raise) is a fixed
    // amount at today's price; anything else is judged by how far it strays from the median.
    let typical: Cents;
    let variableAmount: boolean;
    let toleranceBps: number;
    let amountScore: number;
    const steps = priceLevels(dates.map((date, i) => ({ date, amountCents: amounts[i] })));
    if (steps) {
      typical = steps.levels.at(-1)!.amountCents;
      variableAmount = false;
      toleranceBps = 1000;
      amountScore = 25 * (1 - steps.setAside / amounts.length);
    } else {
      typical = median(amounts);
      const deviations = amounts.map((a) => Math.abs(a - typical) / Math.abs(typical));
      const within10 = deviations.filter((d) => d <= 0.1).length / amounts.length;
      const within35 = deviations.filter((d) => d <= 0.35).length / amounts.length;
      if (within35 < 0.7) continue;
      variableAmount = within10 < 0.8;
      const maxDev = Math.max(...deviations.filter((d) => d <= 0.35));
      toleranceBps = variableAmount ? Math.min(5000, Math.max(1500, Math.ceil(maxDev * 100) * 100 + 500)) : 1000;
      amountScore = variableAmount ? within35 * 15 : within10 * 25;
    }

    const sample = byDate.get(lastDate)![0];
    const confidence = Math.round(Math.min(1, dates.length / (frequency === "annual" ? 3 : 6)) * 40 + regularity * 35 + amountScore);
    const anchor = cadence ? cadence.anchor : MONTH_STEP[frequency] ? monthlyAnchor(dates) : lastDate;
    const nextDue = nextOccurrence(frequency, anchor, dueAfter(frequency, lastDate));
    found.push({
      accountId: sample.accountId,
      merchantKey: sample.merchantKey!,
      payee: sample.payee,
      categoryId: mostCommon(list.map((t) => t.categoryId)),
      frequency,
      amountCents: typical,
      amountToleranceBps: toleranceBps,
      variableAmount,
      occurrences: dates.length,
      firstDate: dates[0],
      lastDate,
      anchorDate: anchor,
      nextDueDate: nextDue,
      confidence: Math.min(100, confidence),
      isSubscription: typical < 0 && !variableAmount && looksLikeSubscription(sample.payee, sample.merchantKey),
    });
  }
  return found.sort((a, b) => b.confidence - a.confidence || a.payee.localeCompare(b.payee));
}

function mostCommon<T>(values: T[]): T | null {
  const counts = new Map<T, number>();
  for (const v of values) if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T | null = null;
  let n = 0;
  for (const [v, c] of counts) if (c > n) [best, n] = [v, c];
  return best;
}

// -------------------------------------------------------------------------------------------------
// Matching occurrences to payments
// -------------------------------------------------------------------------------------------------

export interface SeriesForMatch {
  id: string;
  accountId: string | null;
  merchantKey: string | null;
  payee: string | null;
  amountCents: Cents;
  amountToleranceBps: number;
  frequency: RecurringFrequency;
}

export type OccurrenceStatus = "paid" | "upcoming" | "due_today" | "overdue";

export interface Occurrence {
  seriesId: string;
  date: ISODate;
  status: OccurrenceStatus;
  paidTransactionId: string | null;
  paidDate: ISODate | null;
  paidAmountCents: Cents | null;
}

/**
 * Status of each occurrence: paid when a transaction from the same account and merchant (or same
 * payee text) with a matching amount falls within the frequency's window; each payment is used once.
 */
export function matchOccurrences(
  series: SeriesForMatch,
  dates: ISODate[],
  history: HistoryTx[],
  today: ISODate,
  used: Set<string> = new Set(),
): Occurrence[] {
  const window = matchWindowDays(series.frequency);
  const payee = series.payee?.trim().toLowerCase() || null;
  const candidates = history.filter(
    (t) =>
      (!series.accountId || t.accountId === series.accountId) &&
      (merchantKeysRelated(series.merchantKey, t.merchantKey) || (payee && t.payee.toLowerCase() === payee)) &&
      amountMatches(series.amountCents, t.amountCents, Math.max(series.amountToleranceBps, 1000)),
  );
  return dates.map((date) => {
    let best: HistoryTx | null = null;
    for (const t of candidates) {
      if (used.has(t.id)) continue;
      const dist = Math.abs(diffDays(t.date, date));
      if (dist > window) continue;
      if (!best || dist < Math.abs(diffDays(best.date, date))) best = t;
    }
    if (best) {
      used.add(best.id);
      return { seriesId: series.id, date, status: "paid", paidTransactionId: best.id, paidDate: best.date, paidAmountCents: best.amountCents };
    }
    const status: OccurrenceStatus = date === today ? "due_today" : date < today ? "overdue" : "upcoming";
    return { seriesId: series.id, date, status, paidTransactionId: null, paidDate: null, paidAmountCents: null };
  });
}
