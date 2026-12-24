/**
 * Investment performance (pure: browser + server).
 *
 * The value of an investment account is its recorded balance. Each day's change in value splits into
 * money added or taken out (contributions, withdrawals, transfers) and growth (price moves, dividends,
 * interest, fees):
 *
 *  - Holdings history (the account has holding snapshots): growth = price moves on the shares held
 *    the day before + the dividends, interest and fees in its activity; whatever else changed the
 *    value was money added or taken out. That holds even when the feed misses or mislabels a deposit.
 *    A dividend the feed reports twice (same day, same amount) counts once.
 *  - Balance only: money added = the activity that moves money (linked transfers, contributions,
 *    withdrawals); every other change counts as growth.
 *
 * An account first recorded inside the period brings its first balance in as "newly tracked", never
 * as growth. A period's return is Modified Dietz: growth over the start value plus the money added,
 * each weighted by the share of the period it was invested.
 */
import { addDays, addMonths, daysInMonth, diffDays, type ISODate } from "@/lib/dates";
import { decimalToScaled, divRound, quantityTimesPriceToCents, type Cents } from "@/lib/money";

/* ------------------------------------------------------------------------------------------------ */
/* Periods                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

export const PERFORMANCE_PERIODS = ["1m", "3m", "ytd", "1y", "all"] as const;
export type PerformancePeriod = (typeof PERFORMANCE_PERIODS)[number];
export const DEFAULT_PERFORMANCE_PERIOD: PerformancePeriod = "1y";

export const PERFORMANCE_PERIOD_LABELS: Record<PerformancePeriod, { short: string; long: string }> = {
  "1m": { short: "1M", long: "the past month" },
  "3m": { short: "3M", long: "the past 3 months" },
  ytd: { short: "YTD", long: "this year" },
  "1y": { short: "1Y", long: "the past year" },
  all: { short: "All", long: "since tracking began" },
};

export function parsePerformancePeriod(v: unknown): PerformancePeriod {
  return typeof v === "string" && (PERFORMANCE_PERIODS as readonly string[]).includes(v) ? (v as PerformancePeriod) : DEFAULT_PERFORMANCE_PERIOD;
}

/** The same day `months` months earlier or later, clamped to the month's length (Mar 31 − 1 month = Feb 28). */
export function shiftMonths(date: ISODate, months: number): ISODate {
  const month = addMonths(date.slice(0, 7), months);
  const day = Math.min(Number(date.slice(8, 10)), daysInMonth(month));
  return `${month}-${String(day).padStart(2, "0")}`;
}

/**
 * The day whose closing value starts the period; the period covers the days after it through
 * `today`. "All" starts on the first recorded balance (a year back when there is none yet).
 */
export function periodStartDate(period: PerformancePeriod, today: ISODate, firstTracked: ISODate | null): ISODate {
  switch (period) {
    case "1m":
      return shiftMonths(today, -1);
    case "3m":
      return shiftMonths(today, -3);
    case "ytd":
      return `${Number(today.slice(0, 4)) - 1}-12-31`;
    case "1y":
      return shiftMonths(today, -12);
    case "all":
      return firstTracked && firstTracked < today ? firstTracked : shiftMonths(today, -12);
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* Activity                                                                                         */
/* ------------------------------------------------------------------------------------------------ */

/** flow: money moved in or out · income: dividends, interest · fee: fees, taxes withheld · other: trades and the rest. */
export type ActivityKind = "flow" | "income" | "fee" | "other";

export interface ActivityRow {
  date: ISODate;
  amountCents: Cents;
  isTransfer: boolean;
  providerCategory: string | null;
  description: string | null;
}

const FEED_TYPE = /^(investment|snaptrade):(.+)$/;
const REINVEST_TYPE = /^rei/;
const REINVESTMENT_TYPE = /reinvest/;
const FEE_TYPE = /fee|tax|withhold|commission/;
// "capital": capital gain distributions spelled out ("capital_gain", "long-term capital gain"), as on the Taxes page.
const INCOME_TYPE = /div|interest|income|cap.?gain|capital|distribution/;
const FLOW_TYPE = /contrib|deposit|withdraw|transfer|journal|rollover|crypto_(send|receive)/;

const INCOME_TEXT = /\b(dividends?|div|interest|cap(ital)?\s*gains?)\b/i;
const FEE_TEXT = /\b(fees?|commissions?)\b/i;
const FLOW_TEXT = /\b(contrib\w*|deposits?|withdraw\w*|transfers?|rollover|distribution)\b/i;

/**
 * What an investment account's transaction is. A linked transfer always moves money. A brokerage
 * activity type (`investment:<type>`, SnapTrade) decides next; reinvestment rows (REI, REINVESTOFINCOME,
 * or any negative "...reinvest..." row) are the purchase side of a dividend and stay "other", while a
 * positive "dividend reinvestment" row is the dividend itself. Without a type the description decides,
 * and a negative "dividend" row is taken for the reinvestment purchase.
 */
export function classifyActivity(row: Pick<ActivityRow, "amountCents" | "isTransfer" | "providerCategory" | "description">): ActivityKind {
  if (row.isTransfer) return "flow";
  const type = FEED_TYPE.exec(row.providerCategory ?? "")?.[2];
  if (type) {
    if (REINVEST_TYPE.test(type) || (REINVESTMENT_TYPE.test(type) && row.amountCents < 0)) return "other";
    if (FEE_TYPE.test(type)) return "fee";
    if (INCOME_TYPE.test(type)) return "income";
    if (FLOW_TYPE.test(type)) return "flow";
    return "other";
  }
  const text = row.description ?? "";
  if (INCOME_TEXT.test(text)) return row.amountCents > 0 ? "income" : "other";
  if (FEE_TEXT.test(text)) return "fee";
  if (FLOW_TEXT.test(text)) return "flow";
  return "other";
}

/* ------------------------------------------------------------------------------------------------ */
/* Price moves on held shares                                                                       */
/* ------------------------------------------------------------------------------------------------ */

/** A holding snapshot row whose quantity or value changed, with the row recorded before it. */
export interface HoldingStep {
  /** Security key within the account. */
  key: string;
  /** Grouping key across accounts (the Investments page's: ticker, else `key:<securityKey>`). */
  group: string;
  date: ISODate;
  prevDate: ISODate;
  quantity: string;
  prevQuantity: string;
  valueCents: Cents;
  prevValueCents: Cents;
  /** The row's price a share, when it has one (a holding sold off entirely is recorded at 0 shares with its day's price). */
  price?: string | null;
}

/** A holding missing for longer than this came back rather than moved: no price move is read across the gap. */
export const MAX_STEP_GAP_DAYS = 7;

const SPLIT_MIN_RATIO = 1.2;

/**
 * The price move on the shares held before: today's value per share × yesterday's shares − yesterday's
 * value. Shares bought or sold that day are money, not growth. A split (shares jump while the value
 * barely moves) counts its whole value change as the price move. A holding sold off entirely moves by its
 * shares at the day's price when the row has one (then they leave as money), else not at all.
 */
export function marketMove(step: Pick<HoldingStep, "quantity" | "prevQuantity" | "valueCents" | "prevValueCents" | "price">): Cents {
  const q = decimalToScaled(step.quantity, 6);
  const pq = decimalToScaled(step.prevQuantity, 6);
  const v = step.valueCents;
  const pv = step.prevValueCents;
  if (q === pq) return v - pv;
  if (q === 0n && pq !== 0n && step.price && decimalToScaled(step.price, 6) > 0n) return quantityTimesPriceToCents(step.prevQuantity, step.price) - pv;
  if (q === 0n || pq === 0n || q < 0n !== pq < 0n) return 0;
  if (v > 0 && pv > 0) {
    // Ratios only decide whether this looks like a split; the amount stays integer math.
    const shares = Math.abs(Math.log(Number(q) / Number(pq)));
    const value = Math.abs(Math.log(v / pv));
    if (shares > Math.log(SPLIT_MIN_RATIO) && value < shares / 3) return v - pv;
  }
  return Number(divRound(BigInt(v) * pq, q)) - pv;
}

/* ------------------------------------------------------------------------------------------------ */
/* One account                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

export interface AccountHistory {
  id: string;
  /** Recorded balances in (from, to], plus the last one on or before `from`. Any order. */
  balances: { date: ISODate; cents: Cents }[];
  /** The account's first recorded balance, ever. */
  firstDate: ISODate | null;
  /** Whether the account has any holding snapshots (decides the method). */
  hasHoldings: boolean;
  /** Changed holding rows dated in (from, to]. */
  steps: HoldingStep[];
  /** Its transactions dated in (from, to]. */
  activity: ActivityRow[];
}

export type PerformanceMethod = "holdings" | "balance";

export interface DayFigures {
  added: Cents;
  growth: Cents;
}

export interface AccountPerformance {
  id: string;
  method: PerformanceMethod;
  trackedFrom: ISODate | null;
  /** Value at the close of `from` (0 when tracking began later). */
  startCents: Cents;
  /** Its first balance, when that falls inside the period. */
  openedCents: Cents;
  /** Money added minus money taken out. */
  addedCents: Cents;
  /** Price moves, dividends, interest and fees. */
  growthCents: Cents;
  /** Dividends and interest (part of growth). */
  incomeCents: Cents;
  /** Fees and taxes withheld, negative (part of growth). */
  feesCents: Cents;
  endCents: Cents;
  returnBps: number | null;
  /** Days with figures; the day tracking began carries the opening balance as `added`. */
  days: Map<ISODate, DayFigures>;
  /** Price moves by holding group. */
  bySecurity: Map<string, Cents>;
}

function emptyAccount(h: AccountHistory, method: PerformanceMethod): AccountPerformance {
  return {
    id: h.id,
    method,
    trackedFrom: h.firstDate,
    startCents: 0,
    openedCents: 0,
    addedCents: 0,
    growthCents: 0,
    incomeCents: 0,
    feesCents: 0,
    endCents: 0,
    returnBps: null,
    days: new Map(),
    bySecurity: new Map(),
  };
}

function addTo(map: Map<string, Cents>, key: string, cents: Cents) {
  if (cents) map.set(key, (map.get(key) ?? 0) + cents);
}

/**
 * Where a return is measured from. When nothing was invested at `from`, the period begins with the first
 * money in, which becomes its start: money present for 10 days of a year is measured over those 10 days, not
 * averaged over the year (that would make a 2% fall read as −73%). Null when no money ever came in.
 */
export function returnStart(startCents: Cents, flows: Iterable<[ISODate, Cents]>, from: ISODate, to: ISODate): { from: ISODate; startCents: Cents } | null {
  if (startCents !== 0) return { from, startCents };
  let first: ISODate | null = null;
  let cents: Cents = 0;
  for (const [date, c] of flows) {
    if (!c || date < from || date > to) continue;
    if (first === null || date < first) {
      first = date;
      cents = c;
    } else if (date === first) cents += c;
  }
  return first === null ? null : { from: first, startCents: cents };
}

/**
 * Modified Dietz in basis points: growth / (start + Σ money in × days it was invested / days in the
 * period). Money arriving at the close of day i of T is invested for T − i days. With nothing at the start,
 * the period begins with the first money in (`returnStart`). Null when nothing was invested (or the
 * weighted base isn't positive).
 */
export function modifiedDietzBps(startCents: Cents, flows: Iterable<[ISODate, Cents]>, growthCents: Cents, from: ISODate, to: ISODate): number | null {
  const list = [...flows];
  const start = returnStart(startCents, list, from, to);
  if (!start) return null;
  const T = diffDays(to, start.from);
  if (T <= 0) return null;
  let base = BigInt(start.startCents) * BigInt(T);
  for (const [date, cents] of list) {
    const i = diffDays(date, start.from);
    if (i <= 0 || i > T || !cents) continue;
    base += BigInt(cents) * BigInt(T - i);
  }
  if (base <= 0n) return null;
  return Number(divRound(BigInt(growthCents) * BigInt(T) * 10000n, base));
}

export function accountPerformance(h: AccountHistory, from: ISODate, to: ISODate): AccountPerformance {
  const method: PerformanceMethod = h.hasHoldings ? "holdings" : "balance";
  const balances = [...new Map([...h.balances].sort((a, b) => a.date.localeCompare(b.date)).map((b) => [b.date, b.cents])).entries()];
  const trackedFrom = h.firstDate ?? balances[0]?.[0] ?? null;
  if (!trackedFrom || trackedFrom > to || diffDays(to, from) <= 0) return emptyAccount(h, method);

  let idx = -1;
  let current: Cents = 0;
  /** Balance at the close of `d`; days must be asked in order. */
  const valueAt = (d: ISODate): Cents => {
    while (idx + 1 < balances.length && balances[idx + 1][0] <= d) current = balances[++idx][1];
    return current;
  };

  const out = emptyAccount(h, method);
  out.trackedFrom = trackedFrom;
  const begin = trackedFrom <= from ? from : trackedFrom;
  const beginValue = valueAt(begin);
  if (trackedFrom <= from) out.startCents = beginValue;
  else {
    out.openedCents = beginValue;
    if (beginValue) out.days.set(begin, { added: beginValue, growth: 0 });
  }

  const moves = new Map<ISODate, Cents>();
  for (const s of h.steps) {
    if (s.date <= begin || s.date > to || diffDays(s.date, s.prevDate) > MAX_STEP_GAP_DAYS) continue;
    const m = marketMove(s);
    addTo(moves, s.date, m);
    addTo(out.bySecurity, s.group, m);
  }
  const income = new Map<ISODate, Cents>();
  const fees = new Map<ISODate, Cents>();
  const flows = new Map<ISODate, Cents>();
  // Some feeds report one payment twice (a dividend and its reinvestment): a second typed income row
  // with the same day and amount is counted once, as on the Taxes page.
  const seenIncome = new Set<string>();
  for (const a of h.activity) {
    if (a.date <= begin || a.date > to) continue;
    const kind = classifyActivity(a);
    if (kind === "income") {
      if (a.amountCents > 0 && FEED_TYPE.test(a.providerCategory ?? "")) {
        const key = `${a.date}|${a.amountCents}`;
        if (seenIncome.has(key)) continue;
        seenIncome.add(key);
      }
      addTo(income, a.date, a.amountCents);
    } else if (kind === "fee") addTo(fees, a.date, a.amountCents);
    else if (kind === "flow") addTo(flows, a.date, a.amountCents);
  }

  let prev = beginValue;
  const span = diffDays(to, begin);
  for (let i = 1; i <= span; i++) {
    const d = addDays(begin, i);
    const v = valueAt(d);
    const change = v - prev;
    prev = v;
    const inc = income.get(d) ?? 0;
    const fee = fees.get(d) ?? 0;
    out.incomeCents += inc;
    out.feesCents += fee;
    let added: Cents;
    let growth: Cents;
    if (method === "holdings") {
      growth = (moves.get(d) ?? 0) + inc + fee;
      added = change - growth;
    } else {
      added = flows.get(d) ?? 0;
      growth = change - added;
    }
    out.addedCents += added;
    out.growthCents += growth;
    if (added || growth) out.days.set(d, { added, growth });
  }
  out.endCents = prev;
  const money: [ISODate, Cents][] = [...out.days.entries()].map(([d, f]) => [d, f.added]);
  out.returnBps = modifiedDietzBps(out.startCents, money, out.growthCents, from, to);
  return out;
}

/* ------------------------------------------------------------------------------------------------ */
/* The portfolio                                                                                    */
/* ------------------------------------------------------------------------------------------------ */

export interface SeriesPoint {
  date: ISODate;
  valueCents: Cents;
  /** Start value plus every dollar added since (newly tracked accounts included). */
  investedCents: Cents;
}

export interface PortfolioPerformance {
  from: ISODate;
  to: ISODate;
  /** Earliest day any account was recorded; null without any balance. */
  trackedFrom: ISODate | null;
  startCents: Cents;
  openedCents: Cents;
  addedCents: Cents;
  growthCents: Cents;
  incomeCents: Cents;
  feesCents: Cents;
  endCents: Cents;
  returnBps: number | null;
  /** Annualized return, only when more than a year of the period is tracked. */
  annualizedBps: number | null;
  series: SeriesPoint[];
  bySecurity: Map<string, Cents>;
  /** Money added on each day (an account first recorded inside the period brings its first balance). */
  flows: [ISODate, Cents][];
}

export function combinePerformance(accounts: AccountPerformance[], from: ISODate, to: ISODate): PortfolioPerformance {
  const tracked = accounts.filter((a) => a.trackedFrom && a.trackedFrom <= to);
  const trackedFrom = tracked.reduce<ISODate | null>((m, a) => (!m || a.trackedFrom! < m ? a.trackedFrom : m), null);
  const sum = (f: (a: AccountPerformance) => Cents) => tracked.reduce((s, a) => s + f(a), 0);
  const days = new Map<ISODate, DayFigures>();
  const bySecurity = new Map<string, Cents>();
  for (const a of tracked) {
    for (const [d, f] of a.days) {
      const cur = days.get(d) ?? { added: 0, growth: 0 };
      days.set(d, { added: cur.added + f.added, growth: cur.growth + f.growth });
    }
    for (const [k, c] of a.bySecurity) addTo(bySecurity, k, c);
  }
  const startCents = sum((a) => a.startCents);
  const growthCents = sum((a) => a.growthCents);
  const out: PortfolioPerformance = {
    from,
    to,
    trackedFrom,
    startCents,
    openedCents: sum((a) => a.openedCents),
    addedCents: sum((a) => a.addedCents),
    growthCents,
    incomeCents: sum((a) => a.incomeCents),
    feesCents: sum((a) => a.feesCents),
    endCents: sum((a) => a.endCents),
    returnBps: null,
    annualizedBps: null,
    series: [],
    bySecurity,
    flows: [],
  };
  if (!trackedFrom || diffDays(to, from) <= 0) return out;

  const money: [ISODate, Cents][] = [...days.entries()].map(([d, f]) => [d, f.added]);
  out.flows = money.filter(([, c]) => c !== 0).sort((a, b) => a[0].localeCompare(b[0]));
  out.returnBps = modifiedDietzBps(startCents, money, growthCents, from, to);
  const first = trackedFrom > from ? trackedFrom : from;
  // Annualized over the span the return measures: it may start later than the chart, with the first money in.
  const measured = diffDays(to, returnStart(startCents, money, from, to)?.from ?? first);
  if (out.returnBps !== null && measured > 366 && out.returnBps > -10000) {
    const r = out.returnBps / 10000;
    out.annualizedBps = Math.round((Math.pow(1 + r, 365 / measured) - 1) * 10000);
  }

  let invested = startCents;
  let value = startCents;
  if (first === from) out.series.push({ date: from, valueCents: value, investedCents: invested });
  const drawn = diffDays(to, first); // every day to the period's end, whenever the money came
  for (let i = first === from ? 1 : 0; i <= drawn; i++) {
    const d = addDays(first, i);
    const f = days.get(d);
    if (f) {
      invested += f.added;
      value += f.added + f.growth;
    }
    out.series.push({ date: d, valueCents: value, investedCents: invested });
  }
  return out;
}

/** At most `max` points, evenly spaced, always keeping the first and the last. */
export function thinOut<T>(points: T[], max: number): T[] {
  if (points.length <= max || max < 2) return points;
  const step = (points.length - 1) / (max - 1);
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}
