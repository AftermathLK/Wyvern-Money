import type { ISODate } from "@/lib/dates";
import { percentBps, type Cents } from "@/lib/money";
import type { WatchTarget } from "./custom-report";

/**
 * Watchlists (plain): a saved report's total for its period against a target. "under" is a ceiling (Dining out under
 * $400 a month), "reach" an amount to get to (set aside $1,000 this month). While the period is still running, pace
 * compares the total with the share of the target its days so far would allow.
 */

export type WatchState = "under" | "over" | "reached" | "short";

export interface WatchStatus {
  state: WatchState;
  valueCents: Cents;
  targetCents: Cents;
  /** under: room left (negative = over by); reach: still to go (negative = past it). */
  remainingCents: Cents;
  /** value ÷ target, in basis points. */
  shareBps: number;
  /** Only while the period runs: what the target allows by today, and whether the total is off that pace. */
  pace: { expectedCents: Cents; off: boolean } | null;
}

const DAY = 86_400_000;
const days = (from: ISODate, to: ISODate) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;

export function watchStatus(target: WatchTarget, valueCents: Cents, range: { from: ISODate; to: ISODate }, today: ISODate): WatchStatus {
  const under = target.direction === "under";
  const state: WatchState = under ? (valueCents > target.cents ? "over" : "under") : valueCents >= target.cents ? "reached" : "short";
  let pace: WatchStatus["pace"] = null;
  if (today >= range.from && today < range.to) {
    const expectedCents = Math.round((target.cents * days(range.from, today)) / days(range.from, range.to));
    pace = { expectedCents, off: under ? valueCents > expectedCents : valueCents < expectedCents };
  }
  return {
    state,
    valueCents,
    targetCents: target.cents,
    remainingCents: target.cents - valueCents,
    shareBps: percentBps(valueCents, target.cents),
    pace,
  };
}
