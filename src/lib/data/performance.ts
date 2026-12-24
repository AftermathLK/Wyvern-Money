// Cron-safe (no `server-only`): the books check (`src/lib/books/check.ts`) reads these as each person.
import { sql, type SQL } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { addDays, type ISODate } from "@/lib/dates";
import { BENCHMARKS, blendIndex, compareWithIndex, indexIsStale, totalReturnIndex, type BenchmarkId, type IndexPoint } from "@/lib/finance/benchmarks";
import { priceChangeBps } from "@/lib/finance/investments";
import {
  accountPerformance,
  combinePerformance,
  periodStartDate,
  thinOut,
  type AccountHistory,
  type ActivityRow,
  type HoldingStep,
  type PerformanceMethod,
  type PerformancePeriod,
  type SeriesPoint,
} from "@/lib/finance/performance";
import { normalizeTicker, quoteSymbol } from "@/lib/market/quotes";
import { decimalToScaled, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { listInvestmentAccounts } from "./investments";

/** The chart keeps at most this many days; the summary always uses every day. */
const MAX_SERIES_POINTS = 400;
/** Points in a holding's price sparkline. */
const MAX_TREND_POINTS = 60;
/** How far before the period a holding's last row may sit and still anchor the first day's move. */
const STEP_LOOKBACK_DAYS = 14;
/** How far before the period a comparison fund's last close may sit (a long market closure is four days). */
const BENCHMARK_LOOKBACK_DAYS = 10;

export interface PerformanceAccountView {
  id: string;
  method: PerformanceMethod;
  trackedFrom: ISODate | null;
  startCents: Cents;
  openedCents: Cents;
  addedCents: Cents;
  growthCents: Cents;
  endCents: Cents;
  returnBps: number | null;
}

export interface PriceTrend {
  /** Prices in millionths of a unit, oldest first, evenly thinned. */
  points: number[];
  firstDate: ISODate;
  lastDate: ISODate;
  firstPrice: string;
  lastPrice: string;
  changeBps: number | null;
  /** market: daily closes · recorded: the prices in this app's own holding snapshots. */
  source: "market" | "recorded";
}

/** What the same money, added on the same days, would have become in a market comparison fund. */
export interface BenchmarkView {
  id: BenchmarkId;
  /** ok · no_history: no closes stored yet · starts_later: its closes begin after the money does. */
  status: "ok" | "no_history" | "starts_later";
  /** The first close stored, when it begins too late. */
  indexFrom: ISODate | null;
  /** The fund's newest close, at most today: both sides are compared at its close. */
  asOf: ISODate | null;
  /** That close is more than a long weekend old. */
  stale: boolean;
  investedCents: Cents;
  yoursCents: Cents;
  benchmarkCents: Cents;
  yoursReturnBps: number | null;
  benchmarkReturnBps: number | null;
  ranOutOn: ISODate | null;
}

/** A chart day: the actual value, the money in, and the comparison fund's value (null past its newest close). */
export interface ChartPoint extends SeriesPoint {
  benchmarkCents: Cents | null;
}

export interface PerformanceView {
  period: PerformancePeriod;
  from: ISODate;
  to: ISODate;
  /** First recorded balance of any account here; null without any. */
  trackedFrom: ISODate | null;
  summary: {
    startCents: Cents;
    openedCents: Cents;
    addedCents: Cents;
    growthCents: Cents;
    incomeCents: Cents;
    feesCents: Cents;
    endCents: Cents;
    returnBps: number | null;
    annualizedBps: number | null;
  };
  series: ChartPoint[];
  /** The market comparison asked for (`?vs=`), and how it came out: null when none was asked for or nothing is tracked. */
  compareWith: BenchmarkId | null;
  benchmark: BenchmarkView | null;
  accounts: PerformanceAccountView[];
  /** Price history of each current holding, by the Investments page's holding key. */
  trends: Record<string, PriceTrend>;
  /** Price moves on what was held, by holding key (tracked days only). */
  growthBySecurity: Record<string, Cents>;
}

const idList = (ids: string[]): SQL => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
const textList = (values: string[]): SQL => sql.join(values.map((v) => sql`${v}`), sql`, `);
const groupKey = (ticker: string | null, securityKey: string) => normalizeTicker(ticker) ?? `key:${securityKey}`;

function emptyView(period: PerformancePeriod, from: ISODate, to: ISODate, compareWith: BenchmarkId | null): PerformanceView {
  return {
    period,
    compareWith,
    from,
    to,
    trackedFrom: null,
    summary: { startCents: 0, openedCents: 0, addedCents: 0, growthCents: 0, incomeCents: 0, feesCents: 0, endCents: 0, returnBps: null, annualizedBps: null },
    series: [],
    benchmark: null,
    accounts: [],
    trends: {},
    growthBySecurity: {},
  };
}

/**
 * Value, money added and growth over the period for the investment accounts the caller can see in the
 * scope (the Investments page's accounts), with price history for each current holding and, when
 * `benchmark` is given, what the same money would have become in that market comparison fund.
 */
export async function getPerformanceData(
  auth: AuthContext,
  scope: Scope,
  period: PerformancePeriod,
  today: ISODate,
  benchmark: BenchmarkId | null = null,
): Promise<PerformanceView> {
  const { accounts, holdings } = await listInvestmentAccounts(auth, scope);
  if (!accounts.length) return emptyView(period, periodStartDate(period, today, null), today, benchmark);
  const ids = idList(accounts.map((a) => a.id));

  const firsts = (await db.execute(sql`
    select account_id::text as id, min(snapshot_date)::text as first
    from account_balance_snapshots
    where account_id in (${ids}) and source <> 'derived'
    group by account_id
  `)) as unknown as { id: string; first: string }[];
  const firstBy = new Map(firsts.map((r) => [r.id, r.first]));
  const firstTracked = firsts.reduce<ISODate | null>((m, r) => (!m || r.first < m ? r.first : m), null);
  const from = periodStartDate(period, today, firstTracked);
  if (!firstTracked) return emptyView(period, from, today, benchmark);

  const [balances, opening, withHoldings, steps, activity] = await Promise.all([
    db.execute(sql`
      select account_id::text as id, snapshot_date::text as date, balance_cents::text as cents
      from account_balance_snapshots
      where account_id in (${ids}) and source <> 'derived' and snapshot_date > ${from}::date and snapshot_date <= ${today}::date
    `) as unknown as Promise<{ id: string; date: string; cents: string }[]>,
    db.execute(sql`
      select distinct on (account_id) account_id::text as id, snapshot_date::text as date, balance_cents::text as cents
      from account_balance_snapshots
      where account_id in (${ids}) and source <> 'derived' and snapshot_date <= ${from}::date
      order by account_id, snapshot_date desc
    `) as unknown as Promise<{ id: string; date: string; cents: string }[]>,
    db.execute(sql`
      select a.id::text as id from accounts a
      where a.id in (${ids}) and exists (select 1 from holding_snapshots h where h.account_id = a.id)
    `) as unknown as Promise<{ id: string }[]>,
    // Only rows whose quantity or value changed, each with the row recorded before it.
    db.execute(sql`
      select id, key, ticker, date, prev_date, quantity, prev_quantity, value, prev_value, price from (
        select account_id::text as id, security_key as key, ticker, snapshot_date::text as date,
          quantity::text as quantity, market_value_cents::text as value, price::text as price,
          lag(snapshot_date) over w as prev_d,
          lag(snapshot_date::text) over w as prev_date,
          lag(quantity::text) over w as prev_quantity,
          lag(market_value_cents::text) over w as prev_value,
          lag(quantity) over w as pq, lag(market_value_cents) over w as pmv, quantity as q, market_value_cents as mv
        from holding_snapshots
        where account_id in (${ids}) and snapshot_date between ${addDays(from, -STEP_LOOKBACK_DAYS)}::date and ${today}::date
        window w as (partition by account_id, security_key order by snapshot_date)
      ) x
      where prev_d is not null and date > ${from} and (q <> pq or mv <> pmv)
    `) as unknown as Promise<
      { id: string; key: string; ticker: string | null; date: string; prev_date: string; quantity: string; prev_quantity: string; value: string; prev_value: string; price: string | null }[]
    >,
    db.execute(sql`
      select account_id::text as id, date::text as date, amount_cents::text as cents, is_transfer, provider_category, raw_description as description
      from transactions
      where account_id in (${ids}) and status <> 'pending' and date > ${from}::date and date <= ${today}::date
    `) as unknown as Promise<{ id: string; date: string; cents: string; is_transfer: boolean; provider_category: string | null; description: string | null }[]>,
  ]);

  const histories = new Map<string, AccountHistory>(
    accounts.map((a) => [
      a.id,
      { id: a.id, firstDate: firstBy.get(a.id) ?? null, hasHoldings: false, balances: [], steps: [], activity: [] } satisfies AccountHistory,
    ]),
  );
  for (const r of [...opening, ...balances]) histories.get(r.id)?.balances.push({ date: r.date, cents: Number(r.cents) });
  for (const r of withHoldings) {
    const h = histories.get(r.id);
    if (h) h.hasHoldings = true;
  }
  for (const r of steps) {
    histories.get(r.id)?.steps.push({
      key: r.key,
      group: groupKey(r.ticker, r.key),
      date: r.date,
      prevDate: r.prev_date,
      quantity: r.quantity,
      prevQuantity: r.prev_quantity,
      valueCents: Number(r.value),
      prevValueCents: Number(r.prev_value),
      price: r.price,
    } satisfies HoldingStep);
  }
  for (const r of activity) {
    histories.get(r.id)?.activity.push({
      date: r.date,
      amountCents: Number(r.cents),
      isTransfer: r.is_transfer,
      providerCategory: r.provider_category,
      description: r.description,
    } satisfies ActivityRow);
  }

  const perAccount = [...histories.values()].map((h) => accountPerformance(h, from, today));
  const portfolio = combinePerformance(perAccount, from, today);
  const compared = benchmark && portfolio.trackedFrom ? await compareBenchmark(benchmark, portfolio, from, today) : null;
  const series: ChartPoint[] = portfolio.series.map((p) => ({ ...p, benchmarkCents: compared?.byDay.get(p.date) ?? null }));

  return {
    period,
    compareWith: benchmark,
    from,
    to: today,
    trackedFrom: portfolio.trackedFrom,
    summary: {
      startCents: portfolio.startCents,
      openedCents: portfolio.openedCents,
      addedCents: portfolio.addedCents,
      growthCents: portfolio.growthCents,
      incomeCents: portfolio.incomeCents,
      feesCents: portfolio.feesCents,
      endCents: portfolio.endCents,
      returnBps: portfolio.returnBps,
      annualizedBps: portfolio.annualizedBps,
    },
    series: thinOut(series, MAX_SERIES_POINTS),
    benchmark: compared?.view ?? null,
    accounts: perAccount.map((p) => ({
      id: p.id,
      method: p.method,
      trackedFrom: p.trackedFrom,
      startCents: p.startCents,
      openedCents: p.openedCents,
      addedCents: p.addedCents,
      growthCents: p.growthCents,
      endCents: p.endCents,
      returnBps: p.returnBps,
    })),
    trends: await priceTrends(accounts.map((a) => a.id), holdings, from, today),
    growthBySecurity: Object.fromEntries(portfolio.bySecurity),
  };
}

/** A market comparison fund's total-return levels from a little before `from` (its close on or before that day) to `to`. */
async function benchmarkIndex(id: BenchmarkId, from: ISODate, to: ISODate): Promise<IndexPoint[]> {
  const parts = BENCHMARKS[id].parts;
  const symbols = parts.map((p) => p.symbol);
  const lo = addDays(from, -BENCHMARK_LOOKBACK_DAYS);
  const [closes, dividends] = await Promise.all([
    db.execute(sql`
      select ticker, date::text as date, close::text as close from security_price_history
      where ticker in (${textList(symbols)}) and date between ${lo}::date and ${to}::date
    `) as unknown as Promise<{ ticker: string; date: string; close: string }[]>,
    db.execute(sql`
      select ticker, ex_date::text as date, amount::text as amount from security_dividends
      where ticker in (${textList(symbols)}) and ex_date between ${lo}::date and ${to}::date
    `) as unknown as Promise<{ ticker: string; date: string; amount: string }[]>,
  ]);
  return blendIndex(
    parts.map((p) => ({
      weightBps: p.weightBps,
      index: totalReturnIndex(
        closes.filter((c) => c.ticker === p.symbol),
        dividends.filter((d) => d.ticker === p.symbol),
      ),
    })),
  );
}

async function compareBenchmark(id: BenchmarkId, portfolio: ReturnType<typeof combinePerformance>, from: ISODate, to: ISODate) {
  const cmp = compareWithIndex(
    { from, to, startCents: portfolio.startCents, flows: portfolio.flows, values: portfolio.series },
    await benchmarkIndex(id, from, to),
  );
  const view: BenchmarkView = cmp.ok
    ? {
        id,
        status: "ok",
        indexFrom: null,
        asOf: cmp.asOf,
        stale: indexIsStale(cmp.asOf, to),
        investedCents: cmp.investedCents,
        yoursCents: cmp.yoursCents,
        benchmarkCents: cmp.benchmarkCents,
        yoursReturnBps: cmp.yoursReturnBps,
        benchmarkReturnBps: cmp.benchmarkReturnBps,
        ranOutOn: cmp.ranOutOn,
      }
    : {
        id,
        status: cmp.reason,
        indexFrom: cmp.indexFrom,
        asOf: null,
        stale: false,
        investedCents: 0,
        yoursCents: 0,
        benchmarkCents: 0,
        yoursReturnBps: null,
        benchmarkReturnBps: null,
        ranOutOn: null,
      };
  return { view, byDay: cmp.ok ? cmp.byDay : new Map<ISODate, Cents>() };
}

type HoldingRow = Awaited<ReturnType<typeof listInvestmentAccounts>>["holdings"][number];

/**
 * Each current holding's price from the close of `from` to today: daily market closes when the symbol
 * has them, else the prices recorded in this app's holding snapshots (funds without a public quote).
 */
async function priceTrends(accountIds: string[], holdings: HoldingRow[], from: ISODate, to: ISODate): Promise<Record<string, PriceTrend>> {
  const groups = new Map<string, { symbol: string | null; keys: Set<string> }>();
  for (const h of holdings) {
    const key = groupKey(h.ticker, h.securityKey);
    const g = groups.get(key) ?? { symbol: quoteSymbol(h.ticker, h.securityType), keys: new Set<string>() };
    g.keys.add(h.securityKey);
    groups.set(key, g);
  }
  if (!groups.size) return {};
  const lo = addDays(from, -7);
  const out: Record<string, PriceTrend> = {};
  const build = (points: { date: ISODate; price: string }[], source: PriceTrend["source"]): PriceTrend | null => {
    // Start at the last price on or before `from` when there is one.
    const startAt = points.findLastIndex((p) => p.date <= from);
    const kept = points.slice(Math.max(0, startAt));
    if (kept.length < 2) return null;
    const first = kept[0];
    const last = kept[kept.length - 1];
    return {
      points: thinOut(kept, MAX_TREND_POINTS).map((p) => Number(decimalToScaled(p.price, 6))),
      firstDate: first.date,
      lastDate: last.date,
      firstPrice: first.price,
      lastPrice: last.price,
      changeBps: priceChangeBps(last.price, first.price),
      source,
    };
  };

  const symbols = [...new Set([...groups.values()].map((g) => g.symbol).filter((s): s is string => !!s))];
  const closes = symbols.length
    ? ((await db.execute(sql`
        select ticker, date::text as date, close::text as price from security_price_history
        where ticker in (${textList(symbols)}) and date between ${lo}::date and ${to}::date
        order by ticker, date
      `)) as unknown as { ticker: string; date: string; price: string }[])
    : [];
  const bySymbol = new Map<string, { date: ISODate; price: string }[]>();
  for (const c of closes) {
    const list = bySymbol.get(c.ticker) ?? [];
    list.push({ date: c.date, price: c.price });
    bySymbol.set(c.ticker, list);
  }

  const missing: string[] = [];
  for (const [key, g] of groups) {
    const t = g.symbol ? build(bySymbol.get(g.symbol) ?? [], "market") : null;
    if (t) out[key] = t;
    else missing.push(key);
  }
  if (!missing.length) return out;

  // Recorded prices: per day, the position worth the most (the same security in several accounts).
  const keys = [...new Set(missing.flatMap((k) => [...groups.get(k)!.keys]))];
  const recorded = (await db.execute(sql`
    select distinct on (security_key, snapshot_date) security_key as key, ticker, snapshot_date::text as date, price::text as price
    from holding_snapshots
    where account_id in (${idList(accountIds)}) and security_key in (${textList(keys)})
      and snapshot_date between ${lo}::date and ${to}::date and price > 0
    order by security_key, snapshot_date, market_value_cents desc
  `)) as unknown as { key: string; ticker: string | null; date: string; price: string }[];
  const byGroup = new Map<string, Map<ISODate, string>>();
  for (const r of recorded) {
    const key = groupKey(r.ticker, r.key);
    if (!missing.includes(key)) continue;
    const days = byGroup.get(key) ?? new Map<ISODate, string>();
    if (!days.has(r.date)) days.set(r.date, r.price);
    byGroup.set(key, days);
  }
  for (const [key, days] of byGroup) {
    const t = build(
      [...days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, price]) => ({ date, price })),
      "recorded",
    );
    if (t) out[key] = t;
  }
  return out;
}
