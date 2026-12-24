import { sumCents } from "@/lib/money";

/** How far the holdings may stray from SnapTrade's own total and still be taken as the balance. */
export const HOLDINGS_TOLERANCE_BPS = 2500;
/** Slack for small accounts, where a few dollars are a big share. */
export const HOLDINGS_TOLERANCE_MIN_CENTS = 100;

export interface BalanceInputs {
  /** SnapTrade's `net_value` for the account, in cents; null when it has none yet. */
  netValueCents: number | null;
  /** The account's currency (that of `net_value`). */
  currency: string;
  /** Holdings from this sync, cash included; null when positions couldn't be fetched. */
  holdings: { marketValueCents: number; currency: string }[] | null;
  /** Positions left out of the holdings (futures, CFDs): the holdings then don't cover the account. */
  skipped: number;
}

/**
 * The account balance from one sync. SnapTrade refreshes an account's `net_value` about once a day,
 * while positions come back priced on every sync, so on a day prices moved the two disagree by that
 * move until SnapTrade catches up. The balance is therefore the
 * sum of the holdings when they cover the account: positions came back, none was left out, all in the
 * account's currency, and the sum is within 25% of `net_value` (a day's move stays well inside it; an
 * empty or half-loaded position list doesn't). Otherwise `net_value`; without one the holdings anyway;
 * null when there is nothing at all. `from` says which, so the balance carries that source's time.
 */
export function snaptradeBalanceCents({
  netValueCents,
  currency,
  holdings,
  skipped,
}: BalanceInputs): { cents: number; from: "holdings" | "netValue" } | null {
  const net = netValueCents === null ? null : { cents: netValueCents, from: "netValue" as const };
  if (!holdings) return net;
  const total = { cents: sumCents(holdings.map((h) => h.marketValueCents)), from: "holdings" as const };
  if (!net) return total;
  if (skipped > 0 || holdings.some((h) => h.currency !== currency)) return net;
  const tolerance = Math.max(HOLDINGS_TOLERANCE_MIN_CENTS, Math.floor((Math.abs(net.cents) * HOLDINGS_TOLERANCE_BPS) / 10_000));
  return Math.abs(total.cents - net.cents) <= tolerance ? total : net;
}
