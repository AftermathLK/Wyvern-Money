import { addDays, diffDays, type ISODate } from "@/lib/dates";
import { decimalToScaled, divRound, quantityTimesPriceToCents, sumCents, toDecimal6, type Cents } from "@/lib/money";
import type { PlanActivity, PlanStatement } from "@/lib/import/plan-statement";

/**
 * A retirement plan's history from its quarterly statements (plain, browser + server). Each statement gives every
 * fund's units at the end of the quarter and every contribution, fee, credit, dividend and capital gain by day, units
 * and price. Walking the quarters gives each fund's units on every day; exchanges between funds aren't itemized, so
 * their day is the one whose prices turn the units moved into the dollars the statement shows. Each day's price is a
 * listed fund's close (the fund's own ticker, or a listed fund that follows the same holdings) scaled to pass through
 * every price the statements print; without one, the printed prices are joined by straight lines. Quarter ends carry
 * the statements' own balances, to the cent.
 */

/** Days after the last statement that are still priced at its units (until the account's own history begins). */
export const CARRY_DAYS = 92;
/** A unit difference worth less than this (in cents) at the quarter's end is rounding. */
export const ROUNDING_CENTS = 100;
/** An exchange is dated by its prices when they explain its dollars this closely (basis points). */
export const EXCHANGE_FIT_BPS = 50;
/** A followed fund is used only when its prices keep this close to the printed ones (basis points, after scaling). */
export const REFERENCE_FIT_BPS = 200;

/** A listed fund's daily closes as Yahoo gives them (split-adjusted) and its splits (new units per old unit). */
export interface ReferencePrices {
  symbol: string;
  closes: ReadonlyMap<ISODate, number>;
  splits: ReadonlyMap<ISODate, { numerator: number; denominator: number }>;
  /** The plan fund's own ticker: its units split with it, and its closes are put back to the prices of each day. */
  own: boolean;
}

export interface PlanHistoryInput {
  statements: readonly PlanStatement[];
  /** By fund id (`planFundId`). Missing or null = the printed prices only. */
  references: ReadonlyMap<string, ReferencePrices | null>;
  /** The first day the account has history of its own (a balance or holdings not from this import): nothing from it on. */
  ownFrom: ISODate | null;
  /** The first day of the account's own activity rows: statement rows from that day on are already there. */
  activityFrom: ISODate | null;
  today: ISODate;
}

export interface PlanHolding {
  /** `planFundId`. */
  fund: string;
  units: string;
  price: string;
  valueCents: Cents;
}

export interface PlanDay {
  date: ISODate;
  /** A statement's own balance (its first day's beginning, every quarter's end), or worked out from prices. */
  source: "statement" | "priced";
  balanceCents: Cents;
  holdings: PlanHolding[];
}

export interface PlanFundSummary {
  id: string;
  name: string;
  ticker: string | null;
  /** The listed fund its prices follow, null = printed prices joined by straight lines. */
  reference: string | null;
  own: boolean;
  /** Prices the statements print for it. */
  printed: number;
  /** How far the followed fund's scaled prices stray from the printed ones (basis points), null without one. */
  fitBps: number | null;
  /** First and last day it's held. */
  from: ISODate;
  to: ISODate;
}

export interface PlanExchange {
  date: ISODate;
  /**
   * "price": the day whose prices explain the dollars; "closest": the day that comes nearest, though none explains them
   * closely; "end": no day fits the units, so it sits on the quarter's last day.
   */
  how: "price" | "closest" | "end";
  legs: { fund: string; units: string; cents: Cents }[];
}

export interface PlanSplit {
  date: ISODate;
  fund: string;
  numerator: number;
  denominator: number;
}

export interface PlanActivityRow extends PlanActivity {
  fundId: string;
  ticker: string | null;
}

export interface PlanHistory {
  /** First and last day written (null when nothing is left to write). */
  from: ISODate | null;
  to: ISODate | null;
  days: PlanDay[];
  funds: PlanFundSummary[];
  exchanges: PlanExchange[];
  splits: PlanSplit[];
  /** Statement rows dated before the account's own activity. */
  activity: PlanActivityRow[];
  /** Statement rows the account's own activity already covers. */
  activityCovered: number;
  /** Days after the last statement priced at its units, or null. */
  carried: { from: ISODate; to: ISODate } | null;
  /** Reasons nothing can be written. */
  problems: string[];
  /** Things worth knowing that don't stop it. */
  notes: string[];
}

const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** A fund's identity across statements: its ticker, else its name. */
export function planFundId(fund: { ticker: string | null; name: string }): string {
  return fund.ticker ? fund.ticker.toUpperCase() : `name:${normName(fund.name)}`;
}

const SCALE = 1_000_000n;
const scaled = (u: string) => decimalToScaled(u, 6);
function unitsText(v: bigint): string {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${s.slice(0, -6)}.${s.slice(-6)}`;
}
const priceText = (p: number) => toDecimal6(p.toFixed(6));

function dayRange(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Saturday and Sunday take Friday's price. */
function marketDay(d: ISODate): ISODate {
  const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
  return wd === 6 ? addDays(d, -1) : wd === 0 ? addDays(d, -2) : d;
}

/** A sorted day list's last entry on or before `d`. */
function lastOnOrBefore(sorted: readonly ISODate[], d: ISODate): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= d) {
      at = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return at;
}

/** A reference's price of a day: the last close on or before it, put back to that day's units for the fund's own ticker. */
function referenceReader(ref: ReferencePrices): (d: ISODate) => number | null {
  const days = [...ref.closes.keys()].sort();
  const splits = [...ref.splits].sort((a, b) => a[0].localeCompare(b[0]));
  return (d) => {
    const at = lastOnOrBefore(days, d);
    if (at < 0) return null;
    let close = ref.closes.get(days[at])!;
    if (ref.own) for (const [day, s] of splits) if (day > days[at]) close *= s.numerator / s.denominator;
    return close;
  };
}

/**
 * The prices of one fund from its printed ones: the reference's close times a ratio that is exact on every printed day
 * and changes in a straight line between them (none before the first and after the last). Without a reference the
 * "close" is 1, so the printed prices are joined by straight lines.
 */
export function anchoredPrices(
  anchors: ReadonlyMap<ISODate, number>,
  ref: ReferencePrices | null,
): { priceOn: (d: ISODate) => number | null; fitBps: number | null } {
  const read = ref ? referenceReader(ref) : null;
  const points = [...anchors]
    .map(([d, p]) => {
      const r = read ? read(marketDay(d)) : 1;
      return r && r > 0 && p > 0 ? { day: d, ratio: p / r } : null;
    })
    .filter((x): x is { day: ISODate; ratio: number } => !!x)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (!points.length) return { priceOn: () => null, fitBps: null };
  let fitBps: number | null = null;
  if (read) {
    const sorted = points.map((p) => p.ratio).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    fitBps = Math.round(Math.max(...sorted.map((r) => Math.abs(r / median - 1))) * 10_000);
  }
  const days = points.map((p) => p.day);
  return {
    fitBps,
    priceOn: (d) => {
      const md = marketDay(d);
      const r = read ? read(md) : 1;
      if (r === null) return null;
      // A printed day is exact, whatever day of the week the statement prints it on.
      if (anchors.has(d)) return anchors.get(d)!;
      const at = lastOnOrBefore(days, md);
      let ratio: number;
      if (at < 0) ratio = points[0].ratio;
      else if (at === points.length - 1 || days[at] === md) ratio = points[at].ratio;
      else {
        const a = points[at];
        const b = points[at + 1];
        ratio = a.ratio + ((b.ratio - a.ratio) * diffDays(md, a.day)) / diffDays(b.day, a.day);
      }
      return r * ratio;
    },
  };
}

/** How closely a listed fund's prices, scaled, follow the printed ones (basis points; null without a common day). */
export function referenceFitBps(anchors: ReadonlyMap<ISODate, number>, ref: ReferencePrices): number | null {
  return anchoredPrices(anchors, ref).fitBps;
}

export interface FundInfo {
  id: string;
  name: string;
  ticker: string | null;
}

/** Each fund's name, ticker and printed prices (by fund id), and every statement's names → fund ids, in the given order. */
export function planFunds(statements: readonly PlanStatement[]): {
  info: Map<string, FundInfo>;
  anchors: Map<string, Map<ISODate, number>>;
  idByName: Map<string, string>[];
} {
  const info = new Map<string, FundInfo>();
  const anchors = new Map<string, Map<ISODate, number>>();
  const anchor = (fund: string, d: ISODate, price: number) => {
    if (!(price > 0)) return;
    const m = anchors.get(fund) ?? new Map<ISODate, number>();
    if (!m.has(d)) m.set(d, price);
    anchors.set(fund, m);
  };
  const idByName: Map<string, string>[] = [];
  for (const s of statements) {
    const names = new Map<string, string>();
    for (const f of s.funds) {
      const id = planFundId(f);
      names.set(f.name, id);
      const known = info.get(id);
      info.set(id, { id, name: f.name, ticker: f.ticker ?? known?.ticker ?? null });
    }
    for (const a of s.activity) anchor(names.get(a.fund)!, a.date, Number(a.price));
    // The quarter's last price, when no row prints it: its ending value over its units (to 4 decimals, as funds price).
    for (const f of s.funds) {
      const units = scaled(f.units);
      const id = names.get(f.name)!;
      const printedThatDay = [...(anchors.get(id)?.keys() ?? [])].some((d) => marketDay(d) === marketDay(s.to));
      if (units > 0n && f.endingCents > 0 && !printedThatDay) anchor(id, s.to, Number(divRound(BigInt(f.endingCents) * SCALE * 100n, units)) / 10_000);
    }
    idByName.push(names);
  }

  return { info, anchors, idByName };
}

/** Statements in order, the same period once; problems with the sequence. */
function orderStatements(list: readonly PlanStatement[]): { statements: PlanStatement[]; problems: string[] } {
  const problems: string[] = [];
  const byPeriod = new Map<string, PlanStatement>();
  for (const s of list) {
    const key = `${s.from}|${s.to}`;
    const seen = byPeriod.get(key);
    if (!seen) byPeriod.set(key, s);
    else if (seen.endingCents !== s.endingCents || seen.beginningCents !== s.beginningCents) {
      problems.push(`Two different statements cover ${s.from} to ${s.to}.`);
    }
  }
  const statements = [...byPeriod.values()].sort((a, b) => a.from.localeCompare(b.from));
  const accounts = new Set(statements.map((s) => s.account).filter(Boolean));
  if (accounts.size > 1) problems.push("These statements are from more than one plan account.");
  for (let i = 1; i < statements.length; i++) {
    const a = statements[i - 1];
    const b = statements[i];
    if (b.from <= a.to) problems.push(`The statements for ${a.from} to ${a.to} and ${b.from} to ${b.to} overlap.`);
    else if (b.from !== addDays(a.to, 1)) problems.push(`No statement covers ${addDays(a.to, 1)} to ${addDays(b.from, -1)}: add it, or leave out the ones before it.`);
    else if (a.endingCents !== b.beginningCents) problems.push(`The statement starting ${b.from} doesn't begin where the one before it ended.`);
  }
  for (const s of statements) for (const p of s.problems) problems.push(`${s.from} to ${s.to}: ${p}`);
  return { statements, problems };
}

/** Units of every fund each day of one quarter, from its start units, rows and splits (no exchanges). */
function walkQuarter(
  s: PlanStatement,
  start: Map<string, bigint>,
  rowsByDay: Map<ISODate, { fund: string; units: bigint }[]>,
  splitsOn: (fund: string, d: ISODate) => { numerator: number; denominator: number } | null,
  funds: readonly string[],
): Map<ISODate, Map<string, bigint>> {
  const out = new Map<ISODate, Map<string, bigint>>();
  const u = new Map(start);
  for (const d of dayRange(s.from, s.to)) {
    for (const f of funds) {
      const split = splitsOn(f, d);
      if (split && u.get(f)) u.set(f, divRound(u.get(f)! * BigInt(split.numerator), BigInt(split.denominator)));
    }
    for (const r of rowsByDay.get(d) ?? []) u.set(r.fund, (u.get(r.fund) ?? 0n) + r.units);
    out.set(d, new Map(u));
  }
  return out;
}

export function planHistory(input: PlanHistoryInput): PlanHistory {
  const empty = (problems: string[], notes: string[] = []): PlanHistory => ({
    from: null,
    to: null,
    days: [],
    funds: [],
    exchanges: [],
    splits: [],
    activity: [],
    activityCovered: 0,
    carried: null,
    problems,
    notes,
  });
  if (!input.statements.length) return empty(["No statements."]);
  const { statements, problems } = orderStatements(input.statements);
  if (problems.length) return empty(problems);
  const notes: string[] = [];

  const { info, anchors, idByName } = planFunds(statements);

  // Prices.
  const pricing = new Map<string, ReturnType<typeof anchoredPrices>>();
  const plain = new Map<string, ReturnType<typeof anchoredPrices>>();
  const references = new Map<string, ReferencePrices | null>();
  for (const id of info.keys()) {
    let ref = input.references.get(id) ?? null;
    const a = anchors.get(id) ?? new Map<ISODate, number>();
    let priced = anchoredPrices(a, ref);
    // Sold off before any statement printed a price of it: its own ticker's closes are its prices.
    if (ref?.own && !a.size) {
      const read = referenceReader(ref);
      priced = { priceOn: (d) => read(marketDay(d)), fitBps: 0 };
    } else if (!a.size) {
      notes.push(`${info.get(id)!.name}: no statement prints a price of it and none was found, so it counts as nothing on the days it was held.`);
      ref = null;
      priced = anchoredPrices(a, null);
    } else if (ref && (priced.fitBps === null || priced.fitBps > REFERENCE_FIT_BPS)) {
      notes.push(
        priced.fitBps === null
          ? `${info.get(id)!.name}: ${ref.symbol} has no prices for these days, so the printed prices are joined by straight lines.`
          : `${info.get(id)!.name}: ${ref.symbol} strays ${(priced.fitBps / 100).toFixed(1)}% from the printed prices, so they are joined by straight lines instead.`,
      );
      ref = null;
      priced = anchoredPrices(a, null);
    }
    references.set(id, ref);
    pricing.set(id, priced);
    plain.set(id, ref ? anchoredPrices(a, null) : priced);
  }
  // Days before a followed fund's first close take the printed prices alone.
  const priceOf = (fund: string, d: ISODate) => pricing.get(fund)!.priceOn(d) ?? plain.get(fund)!.priceOn(d);

  // Splits of a fund's own ticker change its units.
  const splitsOn = (fund: string, d: ISODate) => {
    const ref = references.get(fund);
    return ref?.own ? (ref.splits.get(d) ?? null) : null;
  };
  const splits: PlanSplit[] = [];
  /** Units of the end of `to` in those of a day before it. */
  const before = (fund: string, units: bigint, d: ISODate, to: ISODate) => {
    const ref = references.get(fund);
    const since = ref?.own ? [...ref.splits].filter(([day]) => day > d && day <= to) : [];
    return since.reduce((u, [, split]) => divRound(u * BigInt(split.denominator), BigInt(split.numerator)), units);
  };

  // Units day by day.
  const unitsOn = new Map<ISODate, Map<string, bigint>>();
  const exchanges: PlanExchange[] = [];
  let carry = new Map<string, bigint>();
  statements.forEach((s, qi) => {
    const names = idByName[qi];
    const funds = [...new Set([...carry.keys(), ...s.funds.map((f) => names.get(f.name)!)])];
    const rowsByDay = new Map<ISODate, { fund: string; units: bigint }[]>();
    for (const a of s.activity) {
      const list = rowsByDay.get(a.date) ?? [];
      list.push({ fund: names.get(a.fund)!, units: scaled(a.units) });
      rowsByDay.set(a.date, list);
    }
    const endUnits = new Map(s.funds.map((f) => [names.get(f.name)!, scaled(f.units)]));
    for (const f of funds) if (!endUnits.has(f)) endUnits.set(f, 0n);
    for (const f of funds) {
      for (const d of dayRange(s.from, s.to)) {
        const split = splitsOn(f, d);
        if (split) splits.push({ date: d, fund: f, ...split });
      }
    }

    let start = carry;
    if (qi === 0) {
      // Before the first statement only its rows are known: walk back from its end, assuming nothing unlisted. A fund money moved
      // into or out of holds what its beginning balance buys at the price of that day instead, so the move can be dated below.
      start = new Map<string, bigint>();
      const d0 = addDays(s.from, -1);
      for (const f of funds) {
        const fund = s.funds.find((x) => names.get(x.name) === f);
        const p0 = fund?.transfersCents ? priceOf(f, d0) : null;
        if (fund && p0) {
          start.set(f, decimalToScaled((Math.max(fund.beginningCents, 0) / 100 / p0).toFixed(6), 6));
          continue;
        }
        let u = endUnits.get(f)!;
        for (const d of dayRange(s.from, s.to).reverse()) {
          for (const r of rowsByDay.get(d) ?? []) if (r.fund === f) u -= r.units;
          const split = splitsOn(f, d);
          if (split) u = divRound(u * BigInt(split.denominator), BigInt(split.numerator));
        }
        start.set(f, u < 0n ? 0n : u);
      }
      const units0 = new Map(start);
      unitsOn.set(d0, units0);
    }

    const walked = walkQuarter(s, start, rowsByDay, splitsOn, funds);
    const last = walked.get(s.to)!;
    const legs = funds
      .map((f) => {
        const residual = endUnits.get(f)! - (last.get(f) ?? 0n);
        const p = priceOf(f, s.to);
        const cents = p === null ? null : Math.round((Number(residual) / 1e6) * p * 100);
        const fund = s.funds.find((x) => names.get(x.name) === f);
        return { fund: f, residual, cents, transfers: fund?.transfersCents ?? 0 };
      })
      .filter((l) => l.residual !== 0n);
    const rounding = legs.filter((l) => l.cents !== null && Math.abs(l.cents) < ROUNDING_CENTS && l.transfers === 0);
    const moved = legs.filter((l) => !rounding.includes(l));
    /** What moved, in the units of that day (a split since then changed them). */
    const movedOn = (l: (typeof legs)[number], d: ISODate) => before(l.fund, l.residual, d, s.to);

    // Exchanges: the day whose prices turn the moved units into the dollars printed under Transfers.
    let exchangeDay: ISODate | null = null;
    const leftEmpty = new Set<string>();
    if (moved.length) {
      const explained = moved.filter((l) => l.transfers !== 0 && l.transfers > 0 === l.residual > 0n);
      // A fund's own closes are its prices; a followed fund's are only near them, and printed prices joined by lines nearer still.
      const own = explained.filter((l) => references.get(l.fund)?.own);
      const followed = explained.filter((l) => references.get(l.fund) && !references.get(l.fund)!.own);
      const scoring = own.length ? own : followed.length ? followed : explained;
      // A fund left completely is sold on the exchange day; what it is paid later (a year-end distribution) follows the
      // money to the new funds that day, so it stays empty.
      const exited = (l: (typeof moved)[number]) => l.residual < 0n && endUnits.get(l.fund) === 0n;
      const laterCents = (fund: string, d: ISODate) =>
        s.activity
          .filter((a) => a.date > d && names.get(a.fund) === fund)
          .reduce((sum, a) => sum + (Number(scaled(a.units)) / 1e6) * Number(a.price) * 100, 0);
      let best: { day: ISODate; bps: number } | null = null;
      for (const d of dayRange(s.from, s.to)) {
        if (marketDay(d) !== d) continue;
        const ok = moved.every((l) => {
          if (exited(l)) return true;
          for (const [day, units] of walked) {
            const after = day >= d;
            const u = (units.get(l.fund) ?? 0n) + (after ? movedOn(l, day) : 0n);
            if (u < -10n) return false;
          }
          return true;
        });
        if (!ok || !scoring.length) continue;
        // The middle leg's miss, so one fund with a poor price record doesn't hide the day the others agree on.
        const misses = scoring
          .map((l) => {
            const p = priceOf(l.fund, d);
            if (p === null) return Infinity;
            const cents = exited(l)
              ? (Number(walked.get(d)!.get(l.fund) ?? 0n) / 1e6) * p * 100 + laterCents(l.fund, d)
              : (Math.abs(Number(movedOn(l, d))) / 1e6) * p * 100;
            return Math.abs(cents / Math.abs(l.transfers) - 1) * 10_000;
          })
          .sort((a, b) => a - b);
        const bps = misses[Math.ceil((misses.length - 1) / 2)];
        if (!best || bps < best.bps) best = { day: d, bps };
      }
      const how: PlanExchange["how"] = !best || !Number.isFinite(best.bps) ? "end" : best.bps <= EXCHANGE_FIT_BPS ? "price" : "closest";
      exchangeDay = how === "end" ? s.to : best!.day;
      for (const l of moved) if (exited(l)) leftEmpty.add(l.fund);
      exchanges.push({
        date: exchangeDay,
        how,
        legs: moved.map((l) => ({ fund: l.fund, units: unitsText(l.residual), cents: l.transfers || (l.cents ?? 0) })),
      });
      if (how === "closest") notes.push(`${s.from} to ${s.to}: no day's prices quite explain the exchange between funds; it is shown on ${exchangeDay}, the closest.`);
      if (how === "end") notes.push(`${s.from} to ${s.to}: units moved between funds on a day no price explains, so the move is shown on ${s.to}.`);
      const unexplained = moved.filter((l) => !explained.includes(l)).map((l) => info.get(l.fund)!.name);
      if (unexplained.length) notes.push(`${s.from} to ${s.to}: units of ${unexplained.join(", ")} changed without a listed reason.`);
    }

    for (const [d, units] of walked) {
      const u = new Map(units);
      for (const l of rounding) if (d === s.to) u.set(l.fund, (u.get(l.fund) ?? 0n) + l.residual);
      if (exchangeDay) for (const l of moved) if (d >= exchangeDay) u.set(l.fund, leftEmpty.has(l.fund) ? 0n : (u.get(l.fund) ?? 0n) + movedOn(l, d));
      for (const [f, v] of u) if (v < 0n) u.set(f, 0n);
      unitsOn.set(d, u);
    }
    carry = new Map([...endUnits].filter(([, v]) => v !== 0n));
  });

  // Which days to write: from the first statement's beginning, through the last's end plus a carry, before the account's own.
  const first = statements[0];
  const lastStatement = statements.at(-1)!;
  const start = addDays(first.from, -1);
  let end = addDays(lastStatement.to, CARRY_DAYS);
  if (input.ownFrom && addDays(input.ownFrom, -1) < end) end = addDays(input.ownFrom, -1);
  if (addDays(input.today, -1) < end) end = addDays(input.today, -1);
  if (end < start) return empty(["The account's own history already covers every day of these statements."], notes);

  const ends = new Map<ISODate, { statement: PlanStatement; names: Map<string, string>; beginning: boolean }>();
  ends.set(start, { statement: first, names: idByName[0], beginning: true });
  statements.forEach((s, i) => ends.set(s.to, { statement: s, names: idByName[i], beginning: false }));

  const days: PlanDay[] = [];
  const held = new Map<string, { from: ISODate; to: ISODate }>();
  let previous = new Map<string, bigint>();
  const carriedDays: ISODate[] = [];
  for (const d of dayRange(start, end)) {
    let units = unitsOn.get(d);
    if (!units) {
      units = new Map(previous);
      for (const [f, u] of previous) {
        const split = splitsOn(f, d);
        if (!split || !u) continue;
        units.set(f, divRound(u * BigInt(split.numerator), BigInt(split.denominator)));
        splits.push({ date: d, fund: f, ...split });
      }
      carriedDays.push(d);
    }
    const printed = ends.get(d);
    const holdings: PlanHolding[] = [];
    for (const [fund, u] of [...units].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (u === 0n && !(previous.get(fund) ?? 0n)) continue;
      const p = priceOf(fund, d);
      if (p === null) continue;
      const price = priceText(p);
      let valueCents = quantityTimesPriceToCents(unitsText(u), price);
      if (printed) {
        const f = printed.statement.funds.find((x) => printed.names.get(x.name) === fund);
        if (f) valueCents = printed.beginning ? f.beginningCents : f.endingCents;
      }
      holdings.push({ fund, units: unitsText(u), price, valueCents });
      if (u !== 0n) {
        const h = held.get(fund);
        held.set(fund, { from: h?.from ?? d, to: d });
      }
    }
    const balanceCents = printed ? (printed.beginning ? printed.statement.beginningCents : printed.statement.endingCents) : sumCents(holdings.map((h) => h.valueCents));
    days.push({ date: d, source: printed ? "statement" : "priced", balanceCents, holdings });
    previous = units;
  }
  if (first.beginningCents) {
    const startPriced = sumCents(
      [...(unitsOn.get(start) ?? new Map<string, bigint>())].map(([f, u]) => {
        const p = priceOf(f, start);
        return p === null ? 0 : quantityTimesPriceToCents(unitsText(u), priceText(p));
      }),
    );
    if (Math.abs(startPriced - first.beginningCents) > Math.max(ROUNDING_CENTS, Math.abs(first.beginningCents) / 100)) {
      notes.push(`The first statement's beginning balance doesn't match its funds' units: the days before ${first.from} are left out.`);
      days.shift();
    }
  }

  // Nothing held yet (a plan opened during its first statement): history starts with the first units.
  while (days.length && !days[0].holdings.length && days[0].balanceCents === 0) days.shift();

  // Statement rows before the account's own activity.
  const activity: PlanActivityRow[] = [];
  let activityCovered = 0;
  statements.forEach((s, i) => {
    for (const a of s.activity) {
      if (input.activityFrom && a.date >= input.activityFrom) {
        activityCovered++;
        continue;
      }
      const fundId = idByName[i].get(a.fund)!;
      activity.push({ ...a, fundId, ticker: info.get(fundId)?.ticker ?? null });
    }
  });

  const funds: PlanFundSummary[] = [...info.values()]
    .filter((f) => held.has(f.id))
    .map((f) => ({
      id: f.id,
      name: f.name,
      ticker: f.ticker,
      reference: references.get(f.id)?.symbol ?? null,
      own: !!references.get(f.id)?.own,
      printed: anchors.get(f.id)?.size ?? 0,
      fitBps: references.get(f.id) ? pricing.get(f.id)!.fitBps : null,
      from: held.get(f.id)!.from,
      to: held.get(f.id)!.to,
    }))
    .sort((a, b) => a.from.localeCompare(b.from) || a.name.localeCompare(b.name));

  return {
    from: days[0]?.date ?? null,
    to: days.at(-1)?.date ?? null,
    days,
    funds,
    exchanges,
    splits: splits.filter((s, i, all) => all.findIndex((x) => x.date === s.date && x.fund === s.fund) === i),
    activity,
    activityCovered,
    carried: carriedDays.length ? { from: carriedDays[0], to: carriedDays.at(-1)! } : null,
    problems: [],
    notes,
  };
}

/** Days between statements are stored with this balance source; quarter ends with the statements' own. */
export const PRICED_SOURCE = "priced";

/** External id prefix of a statement row (`plan:<hash>`). */
export const PLAN_ID_PREFIX = "plan:";

/**
 * The holding a statement fund continues in the account: the one with its ticker, else its name; else its own key (the
 * ticker, or `plan:<name>`), so a fund the account no longer holds keeps a series of its own.
 */
export function planSecurityKey(
  fund: { ticker: string | null; name: string },
  holdings: readonly { key: string; ticker: string | null; name: string | null }[],
): string {
  const ticker = fund.ticker?.toUpperCase() ?? null;
  const byTicker = ticker ? holdings.find((h) => h.ticker?.toUpperCase() === ticker) : undefined;
  if (byTicker) return byTicker.key;
  const name = normName(fund.name);
  const byName = holdings.find((h) => h.name && normName(h.name) === name);
  if (byName) return byName.key;
  return ticker ?? `plan:${name}`.slice(0, 120);
}

/** The activity type a statement row is stored with (`investment:<type>`, as brokerage feeds are). */
export function planActivityType(kind: PlanActivity["kind"]): string {
  switch (kind) {
    case "credit":
      // A plan's service credit gives back part of its fees.
      return "fee";
    case "capital_gain":
      return "capital_gain";
    default:
      return kind;
  }
}

/** A statement row's description: its type, fund and the statement's words, the way feeds write them. */
export function planRowDescription(row: { kind: PlanActivity["kind"]; label: string; fund: string; ticker: string | null }): string {
  return [planActivityType(row.kind).replace("_", " ").toUpperCase(), row.ticker ?? row.fund, row.label].filter(Boolean).join(" · ").slice(0, 300);
}
