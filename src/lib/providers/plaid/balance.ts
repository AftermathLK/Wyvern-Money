import { negateCents, type Cents } from "@/lib/money";

/**
 * A Plaid account's balance as stored. For cards and loans Plaid reports what is owed as a positive number, so a
 * negative one is money the lender owes the holder (an overpaid card) and is stored positive. `available` is spendable
 * credit on those, never a balance: when Plaid has no current balance, what is owed is the limit less what is left of it.
 * Null when there is nothing to work it out from: never $0.
 */
export function plaidBalanceCents(
  b: { currentCents: Cents | null; availableCents: Cents | null; limitCents: Cents | null },
  isLiability: boolean,
): Cents | null {
  if (!isLiability) return b.currentCents ?? b.availableCents;
  if (b.currentCents !== null) return negateCents(b.currentCents);
  return b.limitCents !== null && b.availableCents !== null ? b.availableCents - b.limitCents : null;
}
