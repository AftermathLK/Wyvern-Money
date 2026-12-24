/**
 * Dividends (Investments): what the shares held now pay in a year, their yield on today's value and on what was paid for
 * them, and when each next goes ex-dividend. Plain module (browser + server): the server reads each security's facts from
 * the dividends already stored by ex-date (`security_dividends`, market data); the page adds them up in the browser.
 *
 * A year per share is the newest year of the security's own schedule: the newest 12 payments of a monthly payer, 4 of a
 * quarterly one, 2 of a half-yearly one, 1 of a yearly one, and any special one between them; anything else (or a schedule that
 * stopped) counts the payments of the last 12 months. A schedule's dates drift by days from year to year, so a plain 12-month window would now and then hold a
 * 13th monthly or a 5th quarterly payment. The next ex-dividend day is estimated: a year after the payment a year ago.
 */
import { addDays, addMonths, daysInMonth, diffDays, isISODate, type ISODate } from "@/lib/dates";
import type { HoldingRowView } from "@/lib/data/investments";
import type { SecurityType } from "@/lib/db/schema";
import { decimalToScaled, percentBps, quantityTimesPriceToCents, sumCents, type Cents } from "@/lib/money";

/** How far back a schedule is read first: about what the first price history fetch of a held security brings. */
const SCHEDULE_DAYS = 400;
/** And for one that pays once a year, whose schedule takes two payments to see. */
export const DIVIDEND_LOOKBACK_DAYS = 800;
/** A security's stored prices must start within this many days after a year ago for its year to be known. */
const COVERAGE_SLACK_DAYS = 7;

export type PayFrequency = 1 | 2 | 4 | 12;

export interface DividendPayment {
  /** Ex-dividend day. */
  date: ISODate;
  /** Per share, a decimal string (`numeric(18,6)`). */
  amount: string;
}

export type DividendFacts =
  /** Cash or a money market fund: it pays interest daily, which isn't listed as dividends. */
  | { status: "cash" }
  /** No ticker, or no stored prices covering the last year. */
  | { status: "unknown"; reason: "no_ticker" | "no_history" }
  | {
      status: "known";
      /** A year's dividends per share, a decimal string; "0.000000" when it paid none. */
      perShare: string;
      /** The payments counted, the newest ones: from `from` to `to`, both ex-dividend days (null when none). */
      counted: number;
      from: ISODate | null;
      to: ISODate | null;
      /** Payments a year when they follow a schedule that's still running; null otherwise. */
      perYear: PayFrequency | null;
      /** About when it next goes ex-dividend (may be past: due, not seen yet); null without a schedule. */
      nextEx: ISODate | null;
    };

const NOT_CASH_QUOTES = new Set(["EQUITY", "ETF", "MUTUALFUND", "CRYPTOCURRENCY"]);

/** Cash or a money market fund (by Yahoo's quote type when it has one, else the feed's security type). */
export function isCashLike(quoteType: string | null | undefined, securityType: SecurityType): boolean {
  if (quoteType === "MONEYMARKET") return true;
  if (quoteType && NOT_CASH_QUOTES.has(quoteType)) return false;
  return securityType === "cash";
}

/** The same day `months` months later (or earlier), the last day of a shorter month: 2026-01-31 + 1 → 2026-02-28. */
export function shiftMonths(d: ISODate, months: number): ISODate {
  const month = addMonths(d.slice(0, 7), months);
  const day = Math.min(Number(d.slice(8, 10)), daysInMonth(month));
  return `${month}-${String(day).padStart(2, "0")}`;
}

const SCHEDULES: { perYear: PayFrequency; min: number; max: number }[] = [
  { perYear: 12, min: 20, max: 45 },
  { perYear: 4, min: 70, max: 115 },
  { perYear: 2, min: 150, max: 215 },
  { perYear: 1, min: 320, max: 410 },
];

/** Payments a year from the median gap between ex-dividend days (sorted, oldest first); null without a clear schedule. */
export function payFrequency(dates: ISODate[]): PayFrequency | null {
  if (dates.length < 2) return null;
  const gaps = dates
    .slice(1)
    .map((d, i) => diffDays(d, dates[i]))
    .sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  const median = gaps.length % 2 ? gaps[mid] : Math.floor((gaps[mid - 1] + gaps[mid]) / 2);
  return SCHEDULES.find((s) => median >= s.min && median <= s.max)?.perYear ?? null;
}

function addAmounts(values: string[]): string {
  const scaled = values.reduce((s, v) => s + decimalToScaled(v, 6), 0n);
  const neg = scaled < 0n;
  const abs = (neg ? -scaled : scaled).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${abs.slice(0, -6)}.${abs.slice(-6)}`;
}

/**
 * The first day a security's dividends are known from: the later of the day a full fetch asked for (`historyStart`,
 * from which dividends are stored with the prices) and its first stored close. Null when either is missing: history
 * fetched before dividends were stored (its next price update fetches the past year), or no prices.
 */
export function dividendsKnownFrom(historyStart: unknown, firstClose: ISODate | null): ISODate | null {
  if (typeof historyStart !== "string" || !isISODate(historyStart) || !firstClose) return null;
  return historyStart > firstClose ? historyStart : firstClose;
}

/**
 * A security's dividend facts from its stored payments (any order; those after today are ignored) and the day they are
 * known from (`dividendsKnownFrom`). Unknown when that's later than a year ago (a week's slack): payments may be missing.
 */
export function dividendFacts(payments: DividendPayment[], today: ISODate, knownFrom: ISODate | null): DividendFacts {
  const yearAgo = shiftMonths(today, -12);
  if (!knownFrom || diffDays(knownFrom, yearAgo) > COVERAGE_SLACK_DAYS) return { status: "unknown", reason: "no_history" };
  const lookback = addDays(today, -DIVIDEND_LOOKBACK_DAYS);
  const recent = payments
    .filter((p) => p.date > lookback && p.date <= today && decimalToScaled(p.amount, 6) > 0n)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const dates = recent.map((p) => p.date);
  const frequency = payFrequency(dates.filter((d) => d > addDays(today, -SCHEDULE_DAYS))) ?? payFrequency(dates);
  // On the schedule: not a special one, which comes less than half a period after the last.
  const period = 365.25 / (frequency ?? 1);
  const regular = recent.reduce<DividendPayment[]>((on, p) => (on.length && diffDays(p.date, on.at(-1)!.date) < period / 2 ? on : [...on, p]), []);
  const last = regular.at(-1);
  // Still running: the newest payment came within one and a half periods.
  const running = !!frequency && !!last && diffDays(today, last.date) <= Math.round(period * 1.5);
  let counted: DividendPayment[];
  let perYear: PayFrequency | null = null;
  let nextEx: ISODate | null = null;
  if (running && regular.length >= frequency!) {
    const year = regular.slice(-frequency!);
    counted = recent.filter((p) => p.date >= year[0].date);
    perYear = frequency;
    // A year after the payment a year ago keeps a schedule's own dates (some funds' December ones come early).
    nextEx = shiftMonths(year[0].date, 12);
    if (nextEx <= last!.date) nextEx = shiftMonths(last!.date, 12 / frequency!);
  } else {
    counted = recent.filter((p) => p.date > yearAgo);
    // A schedule younger than a year still says when it pays next.
    if (running) nextEx = shiftMonths(last!.date, 12 / frequency!);
  }
  return {
    status: "known",
    perShare: addAmounts(counted.map((p) => p.amount)),
    counted: counted.length,
    from: counted[0]?.date ?? null,
    to: counted.at(-1)?.date ?? null,
    perYear,
    nextEx,
  };
}

/* The page's figures ------------------------------------------------------------------------------- */

export interface DividendPosition {
  holdingId: string;
  quantity: string;
  valueCents: Cents;
  costBasisCents: Cents | null;
}

export interface DividendHolding {
  key: string;
  ticker: string | null;
  name: string;
  facts: DividendFacts;
  positions: DividendPosition[];
}

export interface DividendRow {
  key: string;
  ticker: string | null;
  name: string;
  perShare: string;
  perYear: PayFrequency | null;
  valueCents: Cents;
  yearCents: Cents;
  yieldBps: number | null;
  /** What was paid for the positions that report it, and what those pay a year. */
  costCents: Cents;
  costYearCents: Cents;
  yieldOnCostBps: number | null;
  nextEx: ISODate | null;
}

export interface DividendGroup {
  count: number;
  valueCents: Cents;
  names: string[];
}

export interface DividendSummary {
  /** Securities that paid in the last year, the most a year first. */
  rows: DividendRow[];
  yearCents: Cents;
  /** Today's value of every security whose dividends are known, those that paid none included. */
  valueCents: Cents;
  yieldBps: number | null;
  costCents: Cents;
  costYearCents: Cents;
  yieldOnCostBps: number | null;
  /** The soonest ex-dividend day from today on (else the soonest due one), and who goes ex then. */
  next: { date: ISODate; names: string[] } | null;
  none: DividendGroup;
  unknown: DividendGroup;
  cash: DividendGroup;
}

/** The page's holdings as dividend inputs. */
export function dividendHoldingsOf(rows: HoldingRowView[]): DividendHolding[] {
  return rows.map((h) => ({
    key: h.key,
    ticker: h.ticker,
    name: h.name,
    facts: h.dividends,
    positions: h.positions.map((p) => ({ holdingId: p.holdingId, quantity: p.quantity, valueCents: p.valueCents, costBasisCents: p.costBasisCents })),
  }));
}

/** A position's year: its shares × the year per share, to the cent half up; nothing for no shares or a short position. */
export function positionYearCents(quantity: string, perShare: string): Cents {
  return decimalToScaled(quantity, 6) > 0n ? quantityTimesPriceToCents(quantity, perShare) : 0;
}

const group = (): DividendGroup => ({ count: 0, valueCents: 0, names: [] });

export function dividendSummary(holdings: DividendHolding[], today: ISODate): DividendSummary {
  const none = group();
  const unknown = group();
  const cash = group();
  const rows: DividendRow[] = [];
  let knownValue = 0;
  let costCents = 0;
  let costYearCents = 0;
  for (const h of holdings) {
    const valueCents = sumCents(h.positions.map((p) => p.valueCents));
    const label = h.ticker ?? h.name;
    if (h.facts.status !== "known") {
      const g = h.facts.status === "cash" ? cash : unknown;
      g.count++;
      g.valueCents += valueCents;
      g.names.push(label);
      continue;
    }
    knownValue += valueCents;
    const perShare = h.facts.perShare;
    // Those that paid nothing count in both yields, at nothing a year.
    const withCost = h.positions.filter((p) => p.costBasisCents !== null && p.costBasisCents > 0);
    const rowCost = sumCents(withCost.map((p) => p.costBasisCents!));
    const rowCostYear = sumCents(withCost.map((p) => positionYearCents(p.quantity, perShare)));
    costCents += rowCost;
    costYearCents += rowCostYear;
    if (decimalToScaled(perShare, 6) === 0n) {
      none.count++;
      none.valueCents += valueCents;
      none.names.push(label);
      continue;
    }
    const yearCents = sumCents(h.positions.map((p) => positionYearCents(p.quantity, perShare)));
    rows.push({
      key: h.key,
      ticker: h.ticker,
      name: h.name,
      perShare,
      perYear: h.facts.perYear,
      valueCents,
      yearCents,
      yieldBps: valueCents > 0 ? percentBps(yearCents, valueCents) : null,
      costCents: rowCost,
      costYearCents: rowCostYear,
      yieldOnCostBps: rowCost > 0 ? percentBps(rowCostYear, rowCost) : null,
      nextEx: h.facts.nextEx,
    });
  }
  rows.sort((a, b) => b.yearCents - a.yearCents || b.valueCents - a.valueCents || (a.ticker ?? a.name).localeCompare(b.ticker ?? b.name));
  const yearCents = sumCents(rows.map((r) => r.yearCents));
  const dated = rows.filter((r) => r.nextEx !== null);
  const ahead = dated.filter((r) => r.nextEx! >= today);
  const pool = ahead.length ? ahead : dated;
  const soonest = pool.reduce<ISODate | null>((m, r) => (!m || r.nextEx! < m ? r.nextEx : m), null);
  return {
    rows,
    yearCents,
    valueCents: knownValue,
    yieldBps: knownValue > 0 ? percentBps(yearCents, knownValue) : null,
    costCents,
    costYearCents,
    yieldOnCostBps: costCents > 0 ? percentBps(costYearCents, costCents) : null,
    next: soonest ? { date: soonest, names: pool.filter((r) => r.nextEx === soonest).map((r) => r.ticker ?? r.name) } : null,
    none,
    unknown,
    cash,
  };
}

const FREQUENCY_LABEL: Record<PayFrequency, string> = { 12: "Monthly", 4: "Quarterly", 2: "Twice a year", 1: "Yearly" };

/** "Quarterly", or "Varies" for payments without a schedule. */
export function frequencyLabel(perYear: PayFrequency | null): string {
  return perYear ? FREQUENCY_LABEL[perYear] : "Varies";
}
