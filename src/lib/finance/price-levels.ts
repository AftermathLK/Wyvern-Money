/**
 * Price levels of a repeating charge (pure; plain module, browser + server): what it cost, and when
 * that changed. Amounts are integer cents with their sign (bills negative); dates are ISO strings.
 */
import type { ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";

export interface PricedCharge {
  date: ISODate;
  amountCents: Cents;
}

export interface PriceLevel {
  /** The latest charge at this price (signed). */
  amountCents: Cents;
  from: ISODate;
  to: ISODate;
  count: number;
}

/** Two charges are the same price when they differ by at most 1% or 5 cents (tax rounding). */
export function samePrice(a: Cents, b: Cents): boolean {
  if (a !== 0 && b !== 0 && Math.sign(a) !== Math.sign(b)) return false;
  return Math.abs(a - b) <= Math.max(5, Math.round(Math.max(Math.abs(a), Math.abs(b)) / 100));
}

/**
 * Reads charges (date order, one per day) as a price that holds and changes now and then:
 * consecutive charges at the same price make a level. From four charges on, a lone charge before the
 * latest level (a prorated period, a one-off add-on, a partial first month) is set aside, and the
 * levels around it join when they are at one price. The latest charge always counts, even alone: it
 * is today's price. Null when the charges don't read that way: more than 2 levels (3 from six charges
 * on), or more than one charge in seven set aside (one is always allowed).
 */
export function priceLevels(charges: PricedCharge[]): { levels: PriceLevel[]; setAside: number } | null {
  if (!charges.length) return null;
  const runs: PricedCharge[][] = [];
  for (const c of charges) {
    const run = runs.at(-1);
    if (run && samePrice(run[0].amountCents, c.amountCents)) run.push(c);
    else runs.push([c]);
  }

  let setAside = 0;
  const kept =
    charges.length >= 4
      ? runs.filter((run, i) => {
          const lone = run.length === 1 && i < runs.length - 1;
          if (lone) setAside++;
          return !lone;
        })
      : runs;

  const merged: PricedCharge[][] = [];
  for (const run of kept) {
    const prev = merged.at(-1);
    if (prev && samePrice(prev.at(-1)!.amountCents, run[0].amountCents)) prev.push(...run);
    else merged.push([...run]);
  }

  const maxLevels = charges.length >= 6 ? 3 : 2;
  if (merged.length > maxLevels || setAside > Math.max(1, Math.floor(charges.length / 7))) return null;
  return {
    levels: merged.map((run) => ({ amountCents: run.at(-1)!.amountCents, from: run[0].date, to: run.at(-1)!.date, count: run.length })),
    setAside,
  };
}
