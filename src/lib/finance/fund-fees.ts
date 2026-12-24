/**
 * Fund costs (Investments): what the funds held charge each year (their expense ratio) and what that takes over 10 to 30
 * years. Plain module (browser + server): the page works the figures out in the browser as the growth is typed.
 *
 * A cost is kept in parts per million of the value a year (0.03% = 300), fine enough for 0.015% or 0.0075%. It comes
 * from Yahoo with the monthly fund profile (`security_prices.raw.expensePpm`), or is typed on a holding
 * (`holdings.expense_ratio_ppm`), which wins. Stocks, bonds, crypto, options and cash have no fund cost.
 */
import { z } from "zod";
import type { HoldingRowView } from "@/lib/data/investments";
import type { SecurityType } from "@/lib/db/schema";
import type { Cents } from "@/lib/money";

/** 10% a year: the most a cost may be. */
export const EXPENSE_MAX_PPM = 100_000;
export const FEE_YEARS = [10, 20, 30] as const;
/** Growth before costs to start with: the retirement page's return before retirement. */
export const FEE_GROWTH_DEFAULT_BPS = 600;
export const FEE_GROWTH_MAX_BPS = 1_500;

export const expensePpmSchema = z.number().int().min(0).max(EXPENSE_MAX_PPM);

const FUND_QUOTES = new Set(["ETF", "MUTUALFUND"]);
const NOT_FUND_QUOTES = new Set(["EQUITY", "CRYPTOCURRENCY", "MONEYMARKET", "CURRENCY", "INDEX", "FUTURE", "OPTION"]);

/**
 * Whether a holding is a fund, with a yearly cost: Yahoo's quote type when it has one, else the feed's security type. A
 * security the feed couldn't type (`other`, e.g. a 401(k) trust fund) counts as a fund whose cost isn't known yet.
 */
export function isFund(quoteType: string | null | undefined, securityType: SecurityType): boolean {
  if (quoteType && FUND_QUOTES.has(quoteType)) return true;
  if (quoteType && NOT_FUND_QUOTES.has(quoteType)) return false;
  return securityType === "etf" || securityType === "mutual_fund" || securityType === "other";
}

/** Yahoo's expense ratio (a fraction, 0.0003 = 0.03%), the first usable of those given, in ppm; null when none is. */
export function expenseFromYahoo(...values: unknown[]): number | null {
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > EXPENSE_MAX_PPM / 1_000_000) continue;
    return Math.round(v * 1_000_000);
  }
  return null;
}

/** "0.03" or "0.03%" → 300: a percent with up to four decimals, 0 to 10; null when it doesn't read. */
export function parseExpense(text: string): number | null {
  const m = text
    .trim()
    .replace(/\s*%$/, "")
    .match(/^(\d{1,2})?(?:\.(\d{1,4}))?$/);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  const ppm = Number(m[1] ?? 0) * 10_000 + Number((m[2] ?? "").padEnd(4, "0"));
  return ppm <= EXPENSE_MAX_PPM ? ppm : null;
}

/** 300 → "0.03%", 150 → "0.015%", 75 → "0.0075%", 12,500 → "1.25%", 0 → "0%". */
export function formatExpense(ppm: number): string {
  const frac = String(ppm % 10_000)
    .padStart(4, "0")
    .replace(/0+$/, "");
  return `${Math.trunc(ppm / 10_000)}${frac ? `.${frac}` : ""}%`;
}

/** The text a cost field starts with: formatExpense without the % sign. */
export function expenseInputText(ppm: number): string {
  return formatExpense(ppm).slice(0, -1);
}

/** An average shown to a thousandth of a percent: 405 → "0.041%". */
export function formatAverageExpense(ppm: number): string {
  return formatExpense(Math.round(ppm / 10) * 10);
}

/** A year's cost on a value: value × ppm ÷ 1,000,000 to the cent, half up; nothing on a value at or below zero. */
export function yearlyCostCents(valueCents: Cents, ppm: number): Cents {
  if (valueCents <= 0 || ppm <= 0) return 0;
  return Number((BigInt(valueCents) * BigInt(ppm) + 500_000n) / 1_000_000n);
}

export interface FeePosition {
  holdingId: string;
  valueCents: Cents;
  /** A cost typed on this holding: it wins over Yahoo's. */
  typedPpm: number | null;
  /** The caller may type a cost on it (editor access on its account). */
  editable: boolean;
}

export interface FeeHolding {
  key: string;
  ticker: string | null;
  name: string;
  fund: boolean;
  /** Yahoo's cost for the ticker, if it gave one. */
  fetchedPpm: number | null;
  positions: FeePosition[];
}

/** yahoo: Yahoo's for every position with a cost · typed: typed on every one · mixed: some of each · unknown: none has one. */
export type CostSource = "yahoo" | "typed" | "mixed" | "unknown";

export interface FundCostRow {
  key: string;
  ticker: string | null;
  name: string;
  valueCents: Cents;
  /** Value of the positions whose cost is known. */
  knownValueCents: Cents;
  /** The cost, weighted by value over the positions where it's known; null when none is. */
  ppm: number | null;
  source: CostSource;
  yearlyCents: Cents;
  /** Positions without a cost, of all its positions. */
  unknownCount: number;
  positionCount: number;
  /** Holdings the caller may type a cost on. */
  editableIds: string[];
  /** Some of those carry a typed cost (it can be cleared). */
  typedEditable: boolean;
}

export interface FeeDrag {
  years: number;
  /** The value after `years` at the growth, with no costs. */
  withoutCents: Cents;
  /** The same with this year's costs coming off every year. */
  withCents: Cents;
  /** without − with: the costs plus what that money would have earned. */
  takesCents: Cents;
  /** The share of `withoutCents` they take: 1 − (1 − cost)^years, whatever the growth. */
  takesBps: number;
}

export interface FundCostSummary {
  /** Funds only, the costliest a year first, then the ones not known by value. */
  rows: FundCostRow[];
  fundValueCents: Cents;
  knownFundValueCents: Cents;
  unknownFundValueCents: Cents;
  /** Funds with a position whose cost isn't known. */
  unknownCount: number;
  /** Stocks, bonds, crypto, options and cash: no fund cost. */
  otherValueCents: Cents;
  otherCount: number;
  yearlyCents: Cents;
  /** The funds' cost, weighted by value over those whose cost is known. */
  averageFundPpm: number | null;
  /** The same over everything known (other holdings count at no cost): what comes off each year. */
  portfolioPpm: number | null;
  /** Known funds + other holdings: what the drag is worked out on. Funds of unknown cost are left out. */
  baseCents: Cents;
  growthBps: number;
  drag: FeeDrag[];
}

/** The Investments page's holdings as fund-cost input. */
export function feeHoldingsOf(rows: HoldingRowView[]): FeeHolding[] {
  return rows.map((r) => ({
    key: r.key,
    ticker: r.ticker,
    name: r.name,
    fund: r.fund,
    fetchedPpm: r.fetchedExpensePpm,
    positions: r.positions.map((p) => ({ holdingId: p.holdingId, valueCents: p.valueCents, typedPpm: p.typedExpensePpm, editable: p.feeEditable })),
  }));
}

/** Σ value × ppm over positions with a value above zero, exact. */
function weighted(parts: { valueCents: Cents; ppm: number }[]): bigint {
  return parts.reduce((n, p) => (p.valueCents > 0 ? n + BigInt(p.valueCents) * BigInt(p.ppm) : n), 0n);
}

/** a ÷ b rounded half up, for b > 0. */
function divRound(a: bigint, b: bigint): number {
  return Number((2n * a + b) / (2n * b));
}

export function fundCosts(holdings: FeeHolding[], growthBps: number, years: readonly number[] = FEE_YEARS): FundCostSummary {
  const rows: FundCostRow[] = [];
  const known: { valueCents: Cents; ppm: number }[] = [];
  let fundValueCents = 0;
  let knownFundValueCents = 0;
  let otherValueCents = 0;
  let otherCount = 0;
  let yearlyCents = 0;
  for (const h of holdings) {
    const valueCents = h.positions.reduce((n, p) => n + p.valueCents, 0);
    const costed = h.positions.map((p) => ({ ...p, ppm: p.typedPpm ?? (h.fund ? h.fetchedPpm : 0), typed: p.typedPpm !== null }));
    if (!h.fund && costed.every((p) => !p.typed)) {
      otherValueCents += valueCents;
      otherCount++;
      continue;
    }
    const withCost = costed.filter((p): p is typeof p & { ppm: number } => p.ppm !== null);
    const rowKnownCents = withCost.reduce((n, p) => n + p.valueCents, 0);
    const rowYearly = withCost.reduce((n, p) => n + yearlyCostCents(p.valueCents, p.ppm), 0);
    const typedCount = withCost.filter((p) => p.typed).length;
    const editable = h.positions.filter((p) => p.editable);
    known.push(...withCost);
    fundValueCents += valueCents;
    knownFundValueCents += rowKnownCents;
    yearlyCents += rowYearly;
    rows.push({
      key: h.key,
      ticker: h.ticker,
      name: h.name,
      valueCents,
      knownValueCents: rowKnownCents,
      ppm: withCost.length && rowKnownCents > 0 ? divRound(weighted(withCost), BigInt(rowKnownCents)) : withCost.length ? withCost[0].ppm : null,
      source: !withCost.length ? "unknown" : typedCount === withCost.length ? "typed" : typedCount ? "mixed" : "yahoo",
      yearlyCents: rowYearly,
      unknownCount: costed.length - withCost.length,
      positionCount: costed.length,
      editableIds: editable.map((p) => p.holdingId),
      typedEditable: editable.some((p) => p.typedPpm !== null),
    });
  }
  rows.sort((a, b) => (a.ppm === null) !== (b.ppm === null) ? (a.ppm === null ? 1 : -1) : b.yearlyCents - a.yearlyCents || b.valueCents - a.valueCents);

  const sum = weighted(known);
  const baseCents = knownFundValueCents + otherValueCents;
  const rate = baseCents > 0 ? Math.min(1, Number(sum) / 1_000_000 / baseCents) : 0;
  const growth = 1 + growthBps / 10_000;
  const drag =
    baseCents > 0
      ? years.map((n) => {
          const withoutCents = Math.round(baseCents * growth ** n);
          const withCents = Math.round(baseCents * (growth * (1 - rate)) ** n);
          return { years: n, withoutCents, withCents, takesCents: withoutCents - withCents, takesBps: Math.round((1 - (1 - rate) ** n) * 10_000) };
        })
      : [];
  return {
    rows,
    fundValueCents,
    knownFundValueCents,
    unknownFundValueCents: fundValueCents - knownFundValueCents,
    unknownCount: rows.filter((r) => r.unknownCount > 0).length,
    otherValueCents,
    otherCount,
    yearlyCents,
    averageFundPpm: knownFundValueCents > 0 ? divRound(sum, BigInt(knownFundValueCents)) : null,
    portfolioPpm: baseCents > 0 ? divRound(sum, BigInt(baseCents)) : null,
    baseCents,
    growthBps,
    drag,
  };
}
