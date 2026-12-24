/**
 * Expected refunds (Transactions → Refunds): which deposit may be the refund, when one is late, and what the
 * cash-flow forecast may count. Pure: no db.
 *
 * A refund comes back to the account the charge was paid from (a card refund to the card, a debit purchase to the
 * checking account), so only that account's deposits are suggested, and a person confirms one. A deposit settles one
 * refund at most, and a refund whose deposit is here (confirmed or only suggested) is never planned again: it never
 * counts twice.
 */
import { addDays, type ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { merchantKeysRelated } from "./recurring";

/** A deposit this many days after the refund was due is still suggested. */
export const LATE_MATCH_DAYS = 60;
/** Suggestions shown per refund. */
export const MAX_SUGGESTIONS = 3;
/** A late refund still counts (today) in the forecast for this many days. */
export const FORECAST_LATE_DAYS = 7;
/** The latest a refund may be expected: this many days after its charge. */
export const MAX_EXPECT_DAYS = 400;

export interface RefundFacts {
  id: string;
  accountId: string;
  chargeDate: ISODate;
  /** The charge, negative. */
  chargeCents: Cents;
  merchantKey: string | null;
  /** What should come back, positive. */
  amountCents: Cents;
  expectedBy: ISODate;
}

export interface DepositRow {
  id: string;
  accountId: string;
  date: ISODate;
  amountCents: Cents;
  merchantKey: string | null;
  isTransfer: boolean;
}

export interface RefundSuggestion {
  transactionId: string;
  /** Exactly the amount expected. */
  exact: boolean;
  /** From the merchant that charged. */
  sameMerchant: boolean;
}

/**
 * Deposits that may be this refund, best first: on the charge's account, money in that isn't a transfer, on or after
 * the charge and at most `LATE_MATCH_DAYS` past the due day, no more than the charge, not settling another refund,
 * and either exactly the amount or from the same merchant. Exact and same merchant first, then the nearest amount,
 * then the earliest.
 */
export function refundSuggestions(r: RefundFacts, deposits: readonly DepositRow[], claimed: ReadonlySet<string>): RefundSuggestion[] {
  const last = addDays(r.expectedBy, LATE_MATCH_DAYS);
  const out: (RefundSuggestion & { gap: number; date: ISODate })[] = [];
  for (const d of deposits) {
    if (d.accountId !== r.accountId || d.isTransfer || d.amountCents <= 0 || claimed.has(d.id)) continue;
    if (d.date < r.chargeDate || d.date > last || d.amountCents > -r.chargeCents) continue;
    const exact = d.amountCents === r.amountCents;
    const sameMerchant = merchantKeysRelated(r.merchantKey, d.merchantKey);
    if (!exact && !sameMerchant) continue;
    out.push({ transactionId: d.id, exact, sameMerchant, gap: Math.abs(d.amountCents - r.amountCents), date: d.date });
  }
  const rank = (s: RefundSuggestion) => (s.exact ? 1 : 0) + (s.sameMerchant ? 2 : 0);
  return out
    .sort((a, b) => rank(b) - rank(a) || a.gap - b.gap || a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ transactionId, exact, sameMerchant }) => ({ transactionId, exact, sameMerchant }));
}

/** Late: still open the day after it was due. */
export function refundLate(expectedBy: ISODate, today: ISODate): boolean {
  return today > expectedBy;
}

/**
 * The day the forecast counts an open refund on, or null: one with a deposit here already (even only suggested) is
 * never counted, one past due counts today for `FORECAST_LATE_DAYS`, one due past the horizon not at all.
 */
export function refundForecastDate(r: { expectedBy: ISODate; hasDeposit: boolean }, today: ISODate, end: ISODate): ISODate | null {
  if (r.hasDeposit) return null;
  if (r.expectedBy < today) return r.expectedBy >= addDays(today, -FORECAST_LATE_DAYS) ? today : null;
  return r.expectedBy <= end ? r.expectedBy : null;
}

export interface RefundEntryProblem {
  field: "amount" | "date";
  message: string;
}

/** What a person typed for an expected refund, checked in the browser and again on the server. */
export function refundEntryProblem(input: { amountCents: Cents; expectedBy: ISODate }, charge: { date: ISODate; amountCents: Cents }): RefundEntryProblem | null {
  if (charge.amountCents >= 0) return { field: "amount", message: "Only money that left the account can come back as a refund." };
  if (input.amountCents <= 0) return { field: "amount", message: "Enter the amount you expect back." };
  if (input.amountCents > -charge.amountCents) return { field: "amount", message: "A refund can't be more than the charge." };
  if (input.expectedBy < charge.date) return { field: "date", message: "The date can't be before the charge." };
  if (input.expectedBy > addDays(charge.date, MAX_EXPECT_DAYS)) return { field: "date", message: "Pick a date within about a year of the charge." };
  return null;
}
