/**
 * Market comparison (plain: browser + server): what the same money, added on the same days, would have
 * become in an index fund or a mix of two.
 *
 * An index fund's level follows its total return: each day's close plus any dividend going ex that day,
 * over the previous close (dividends reinvested at the ex-day's close). A mix is kept at its weights every
 * day. The money is Performance's: the value at the start of the period plus each day's money added
 * (an account first recorded inside the period brings its first balance in on that day), bought or sold
 * at that day's close. These are estimates: index levels and units are ordinary decimals, and only the
 * values shown are rounded to cents.
 */
import { diffDays, type ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { modifiedDietzBps } from "./performance";

/* ------------------------------------------------------------------------------------------------ */
/* The choices                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export const BENCHMARK_IDS = ["sp500", "us", "world", "bonds", "6040"] as const;
export type BenchmarkId = (typeof BENCHMARK_IDS)[number];

export interface Benchmark {
  id: BenchmarkId;
  label: string;
  /** The funds it is made of (Yahoo symbols) and their weights in basis points, adding to 10,000. */
  parts: { symbol: string; weightBps: number }[];
}

export const BENCHMARKS: Record<BenchmarkId, Benchmark> = {
  sp500: { id: "sp500", label: "S&P 500", parts: [{ symbol: "VOO", weightBps: 10_000 }] },
  us: { id: "us", label: "US stock market", parts: [{ symbol: "VTI", weightBps: 10_000 }] },
  world: { id: "world", label: "World stocks", parts: [{ symbol: "VT", weightBps: 10_000 }] },
  bonds: { id: "bonds", label: "US bonds", parts: [{ symbol: "BND", weightBps: 10_000 }] },
  "6040": {
    id: "6040",
    label: "60/40 stocks and bonds",
    parts: [
      { symbol: "VTI", weightBps: 6_000 },
      { symbol: "BND", weightBps: 4_000 },
    ],
  },
};

export const DEFAULT_BENCHMARK: BenchmarkId = "sp500";

/** Every fund a comparison may need: their prices and dividends are kept even when nobody holds them. */
export const BENCHMARK_SYMBOLS: readonly string[] = [...new Set(BENCHMARK_IDS.flatMap((id) => BENCHMARKS[id].parts.map((p) => p.symbol)))];

/** The funds, as people see them: "VOO", "VTI 60% · BND 40%". */
export function benchmarkFunds(b: Benchmark): string {
  return b.parts.length === 1 ? b.parts[0].symbol : b.parts.map((p) => `${p.symbol} ${p.weightBps / 100}%`).join(" · ");
}

/** `?vs=`: a benchmark, "none" for no comparison, anything else the default. */
export function parseBenchmark(v: unknown): BenchmarkId | null {
  if (v === "none") return null;
  return typeof v === "string" && (BENCHMARK_IDS as readonly string[]).includes(v) ? (v as BenchmarkId) : DEFAULT_BENCHMARK;
}

/* ------------------------------------------------------------------------------------------------ */
/* Index levels                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

/** A daily close as stored (a decimal string). */
export interface Close {
  date: ISODate;
  close: string;
}

/** A dividend per share, by its ex-date. */
export interface Dividend {
  date: ISODate;
  amount: string;
}

export interface IndexPoint {
  date: ISODate;
  level: number;
}

/**
 * A fund's total-return level on each day it closed, 1 on the first: close plus the dividend going ex
 * that day, over the previous close. A dividend dated on a day without a close counts on the next close;
 * one on or before the first close is already behind it.
 */
export function totalReturnIndex(closes: Close[], dividends: Dividend[]): IndexPoint[] {
  const days = [...new Map(closes.map((c) => [c.date, Number(c.close)])).entries()]
    .filter(([, c]) => Number.isFinite(c) && c > 0)
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (!days.length) return [];
  const divs = dividends
    .map((d) => ({ date: d.date, amount: Number(d.amount) }))
    .filter((d) => Number.isFinite(d.amount) && d.amount > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const out: IndexPoint[] = [{ date: days[0][0], level: 1 }];
  let j = 0;
  while (j < divs.length && divs[j].date <= days[0][0]) j++;
  for (let i = 1; i < days.length; i++) {
    const [date, close] = days[i];
    let paid = 0;
    while (j < divs.length && divs[j].date <= date) paid += divs[j++].amount;
    out.push({ date, level: (out[i - 1].level * (close + paid)) / days[i - 1][1] });
  }
  return out;
}

/**
 * A mix kept at its weights every day, 1 on the first day every part has a level. A part without a
 * close that day (a holiday on its market alone) stays where it was.
 */
export function blendIndex(parts: { weightBps: number; index: IndexPoint[] }[]): IndexPoint[] {
  const live = parts.filter((p) => p.weightBps > 0);
  if (!live.length || live.some((p) => !p.index.length)) return [];
  if (live.length === 1) return live[0].index;
  const start = live.reduce((m, p) => (p.index[0].date > m ? p.index[0].date : m), live[0].index[0].date);
  const dates = [...new Set(live.flatMap((p) => p.index.map((x) => x.date)))].filter((d) => d >= start).sort();
  const total = live.reduce((s, p) => s + p.weightBps, 0);
  const pos = live.map(() => 0);
  const levelOn = (k: number, d: ISODate) => {
    const idx = live[k].index;
    while (pos[k] + 1 < idx.length && idx[pos[k] + 1].date <= d) pos[k]++;
    return idx[pos[k]].level;
  };
  let prev = live.map((_, k) => levelOn(k, start));
  const out: IndexPoint[] = [{ date: start, level: 1 }];
  for (const d of dates.slice(1)) {
    const now = live.map((_, k) => levelOn(k, d));
    const growth = live.reduce((s, p, k) => s + (p.weightBps / total) * (now[k] / prev[k]), 0);
    out.push({ date: d, level: out[out.length - 1].level * growth });
    prev = now;
  }
  return out;
}

/** The level at the close of `date`: the last one on or before it, or null before the index starts. */
export function levelAt(index: IndexPoint[], date: ISODate): number | null {
  let lo = 0;
  let hi = index.length - 1;
  let found: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (index[mid].date <= date) {
      found = index[mid].level;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/* ------------------------------------------------------------------------------------------------ */
/* The comparison                                                                                   */
/* ------------------------------------------------------------------------------------------------ */

export interface ComparisonInput {
  /** The period starts at the close of this day. */
  from: ISODate;
  to: ISODate;
  /** Value at the close of `from`. */
  startCents: Cents;
  /** Money added (or taken out) at the close of each day in (from, to]. */
  flows: Iterable<[ISODate, Cents]>;
  /** The actual value at the close of each tracked day through `to`, oldest first. */
  values: { date: ISODate; valueCents: Cents }[];
}

export type Comparison =
  | {
      ok: true;
      /** The last day the index has a close on, at most `to`: both sides are compared there. */
      asOf: ISODate;
      /** The start value plus all money added through `asOf`, the same on both sides. */
      investedCents: Cents;
      yoursCents: Cents;
      benchmarkCents: Cents;
      yoursReturnBps: number | null;
      benchmarkReturnBps: number | null;
      /** The first day money taken out would have been more than the index fund held. */
      ranOutOn: ISODate | null;
      /** The index fund's value at the close of each day of `values` through `asOf`. */
      byDay: Map<ISODate, Cents>;
    }
  | {
      ok: false;
      /** no_history: no index closes yet · starts_later: the index begins after the money does. */
      reason: "no_history" | "starts_later";
      indexFrom: ISODate | null;
    };

/** What the same money, added on the same days, would have become in the index. */
export function compareWithIndex(input: ComparisonInput, index: IndexPoint[]): Comparison {
  if (!index.length) return { ok: false, reason: "no_history", indexFrom: null };
  const indexFrom = index[0].date;
  const flows = [...input.flows].filter(([d, c]) => c !== 0 && d > input.from && d <= input.to).sort((a, b) => a[0].localeCompare(b[0]));
  const firstDay = input.startCents !== 0 ? input.from : (flows[0]?.[0] ?? input.values[0]?.date ?? input.from);
  if (indexFrom > firstDay) return { ok: false, reason: "starts_later", indexFrom };
  const last = index[index.length - 1].date;
  const asOf = last < input.to ? last : input.to;

  let units = input.startCents !== 0 ? input.startCents / levelAt(index, input.from)! : 0;
  let invested = input.startCents;
  let ranOutOn: ISODate | null = null;
  const byFlowDay = new Map<ISODate, Cents>();
  for (const [d, c] of flows) if (d <= asOf) byFlowDay.set(d, (byFlowDay.get(d) ?? 0) + c);
  // Days money moved and days the value is shown, in order.
  const days = [...new Set([...byFlowDay.keys(), ...input.values.map((v) => v.date).filter((d) => d <= asOf)])].sort();
  const byDay = new Map<ISODate, Cents>();
  for (const d of days) {
    const level = levelAt(index, d)!;
    const c = byFlowDay.get(d);
    if (c) {
      units += c / level;
      invested += c;
      if (ranOutOn === null && units * level < -0.5) ranOutOn = d;
    }
    byDay.set(d, Math.round(units * level));
  }
  const benchmarkCents = Math.round(units * levelAt(index, asOf)!);
  const yoursCents = [...input.values].reverse().find((v) => v.date <= asOf)?.valueCents ?? 0;
  const money = [...byFlowDay.entries()];
  return {
    ok: true,
    asOf,
    investedCents: invested,
    yoursCents,
    benchmarkCents,
    yoursReturnBps: modifiedDietzBps(input.startCents, money, yoursCents - invested, input.from, asOf),
    benchmarkReturnBps: modifiedDietzBps(input.startCents, money, benchmarkCents - invested, input.from, asOf),
    ranOutOn,
    byDay,
  };
}

/** Whether the index's newest close is old enough to mention (markets close for at most four days in a row). */
export function indexIsStale(asOf: ISODate, to: ISODate): boolean {
  return diffDays(to, asOf) > 4;
}
