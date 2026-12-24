/**
 * Daily price history planning (plain, cron-safe): where a symbol's next fetch starts, and the dividends
 * and splits read from a Yahoo chart answer. `quotes.ts` does the fetching and storing.
 */
import { z } from "zod";
import { addDays, type ISODate } from "@/lib/dates";
import { toDecimal6 } from "@/lib/money";

/** A held symbol's first fetch reaches this far back. */
export const HISTORY_DAYS = 400;
/** A comparison fund's history reaches back about ten years, so "All" can be compared for a long time. */
export const BENCHMARK_HISTORY_DAYS = 3_660;
/** Later fetches overlap the newest stored days (late corrections). */
export const HISTORY_OVERLAP_DAYS = 7;

export interface HistoryState {
  /** Newest stored day. */
  through: ISODate | null;
  /** The first day a full fetch asked for (`security_prices.raw.historyStart`): dividends are stored from it. */
  historyStart: ISODate | null;
}

/**
 * Where the next fetch starts. A full fetch reaches the whole range: the first one; once for a symbol whose history
 * was fetched before dividends were stored with it (no `historyStart`), so its past dividends arrive; and once for a
 * fund that became a comparison fund after its shorter history was fetched. Otherwise the newest days again.
 */
export function historyFetchStart(state: HistoryState, today: ISODate, comparisonFund: boolean): { from: ISODate; full: boolean } {
  const want = addDays(today, -(comparisonFund ? BENCHMARK_HISTORY_DAYS : HISTORY_DAYS));
  if (!state.through || !state.historyStart) return { from: want, full: true };
  if (comparisonFund && state.historyStart > addDays(want, 30)) return { from: want, full: true };
  return { from: addDays(state.through, -HISTORY_OVERLAP_DAYS), full: false };
}

/** A bar's or event's day in its exchange's time zone (a US bar is stamped at the open, a coin's at midnight UTC). */
export function barDay(d: Date, timeZone: string): ISODate | null {
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** Unvalidated answers carry event times as Unix seconds; validated ones as dates. */
const eventTime = z.union([z.date(), z.number(), z.string()]).transform((t) => (t instanceof Date ? t : typeof t === "number" ? new Date(t < 1e12 ? t * 1000 : t) : new Date(t)));
const dividendEvent = z.object({ amount: z.number().finite().positive(), date: eventTime });
const splitEvent = z.object({ date: eventTime, numerator: z.number().finite().positive().nullish(), denominator: z.number().finite().positive().nullish() });

export interface ChartEvents {
  /** Dividend per share by ex-day, as a decimal string (two on one day are added). */
  dividends: Map<ISODate, string>;
  /** Split days, oldest first. */
  splits: ISODate[];
}

/** Dividends and splits from a chart answer's `events`; anything malformed is skipped. */
export function readChartEvents(events: unknown, timeZone: string): ChartEvents {
  const e = (events && typeof events === "object" ? events : {}) as { dividends?: unknown; splits?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : []);
  const sums = new Map<ISODate, number>();
  for (const raw of list(e.dividends)) {
    const r = dividendEvent.safeParse(raw);
    const day = r.success ? barDay(r.data.date, timeZone) : null;
    if (r.success && day) sums.set(day, (sums.get(day) ?? 0) + r.data.amount);
  }
  const splits = new Set<ISODate>();
  for (const raw of list(e.splits)) {
    const r = splitEvent.safeParse(raw);
    const day = r.success ? barDay(r.data.date, timeZone) : null;
    if (day && r.success && r.data.numerator !== r.data.denominator) splits.add(day);
  }
  return {
    dividends: new Map([...sums].sort((a, b) => a[0].localeCompare(b[0])).map(([d, a]) => [d, toDecimal6(a.toFixed(6))])),
    splits: [...splits].sort(),
  };
}

/**
 * A split newer than the last one handled. Yahoo re-scales every earlier close and dividend when a
 * fund splits, so stored days from before this fetch's window must be fetched again.
 */
export function newSplit(splits: ISODate[], lastSplit: ISODate | null): ISODate | null {
  const newest = splits.at(-1) ?? null;
  return newest && (!lastSplit || newest > lastSplit) ? newest : null;
}

/** Splits from a chart answer's `events` with their ratios (new units per old unit), by day; anything malformed is skipped. */
export function readSplitRatios(events: unknown, timeZone: string): Map<ISODate, { numerator: number; denominator: number }> {
  const e = (events && typeof events === "object" ? events : {}) as { splits?: unknown };
  const list = Array.isArray(e.splits) ? e.splits : e.splits && typeof e.splits === "object" ? Object.values(e.splits) : [];
  const out = new Map<ISODate, { numerator: number; denominator: number }>();
  for (const raw of list) {
    const r = splitEvent.safeParse(raw);
    const day = r.success ? barDay(r.data.date, timeZone) : null;
    if (!day || !r.success || !r.data.numerator || !r.data.denominator || r.data.numerator === r.data.denominator) continue;
    out.set(day, { numerator: r.data.numerator, denominator: r.data.denominator });
  }
  return new Map([...out].sort((a, b) => a[0].localeCompare(b[0])));
}

/** At most this many searches for one fund's name. */
export const FUND_SEARCH_TRIES = 8;

/**
 * Searches that may find a listed class of a fund a plan names its own way: the name, then without a trailing
 * share-class code ("K", "R6", "Instl"), then with one word left out (plans add a brand Yahoo doesn't list, as
 * in "Fundco Plan Target Index 2035": Yahoo knows "Fundco Target Index 2035"), then shorter from the end,
 * down to three words. Numbers (a target year) are always kept.
 */
export function fundSearchQueries(name: string): string[] {
  const words = name.replace(/[^A-Za-z0-9&.\- ]+/g, " ").split(/\s+/).filter(Boolean).slice(0, 12);
  const base = words.length > 2 && /^([A-Z]{1,2}\d?|R\d|Instl?|Inst|Admiral|Investor|Retire(ment)?)$/i.test(words.at(-1)!) ? words.slice(0, -1) : words;
  const out = [words, base];
  if (base.length > 3) for (let i = 0; i < base.length; i++) if (/^[A-Za-z]/.test(base[i]) && i < base.length - 1) out.push(base.filter((_, j) => j !== i));
  for (let n = base.length - 1; n >= Math.min(3, base.length); n--) out.push(base.slice(0, n));
  return [...new Set(out.filter((w) => w.length).map((w) => w.join(" ")))].slice(0, FUND_SEARCH_TRIES);
}
