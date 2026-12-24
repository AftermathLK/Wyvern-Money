/**
 * Credit cards (Accounts → Cards): how much of each limit is used, when the statement closes, and whether the cash on
 * hand covers what the cards owe. Plain module (browser + server, no db). Facts only, never advice.
 */
import { z } from "zod";
import { addDays, type ISODate } from "@/lib/dates";
import { divideCents, percentBps, sumCents, type Cents } from "@/lib/money";

/** Spending is averaged over this many days for the cash buffer. */
export const BUFFER_DAYS = 90;
/** Card limits typed by a person are at most this (a million dollars). */
export const MAX_LIMIT_CENTS = 100_000_000;

/**
 * What a person typed about a card, in `accounts.metadata.card`: its limit (only used when the bank sends none) and
 * the day its statement closes (only used until a PDF statement shows it).
 */
export const cardDetailsSchema = z.object({
  limitCents: z.number().int().positive().max(MAX_LIMIT_CENTS).nullable(),
  closingDay: z.number().int().min(1).max(31).nullable(),
  updatedAt: z.string().optional(),
});
export type CardDetails = z.infer<typeof cardDetailsSchema>;

export function cardDetailsOf(metadata: unknown): CardDetails | null {
  const raw = (metadata as { card?: unknown } | null)?.card;
  const parsed = cardDetailsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** What a card owes (its balance is negative when it does): a credit balance owes nothing. */
export function owedOn(balanceCents: Cents): Cents {
  return balanceCents < 0 ? -balanceCents : 0;
}

/** Share of the limit used, in basis points; null without a limit. */
export function cardUseBps(owedCents: Cents, limitCents: Cents | null): number | null {
  return limitCents && limitCents > 0 ? percentBps(owedCents, limitCents) : null;
}

const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Day of the month a date stands for: the month's last day counts as 31 ("closes at month end"). */
function dayOf(date: ISODate): number {
  const [y, m, d] = date.split("-").map(Number);
  return d === lastDayOf(y, m) ? 31 : d;
}

/**
 * The day a card's statement usually closes, from its statements' closing dates: the most common day, a tie going to
 * the most recent statement. Null with none.
 */
export function usualClosingDay(closings: readonly ISODate[]): number | null {
  if (!closings.length) return null;
  const sorted = [...new Set(closings)].sort();
  const counts = new Map<number, { n: number; last: ISODate }>();
  for (const c of sorted) {
    const d = dayOf(c);
    const cur = counts.get(d);
    counts.set(d, { n: (cur?.n ?? 0) + 1, last: c });
  }
  return [...counts].sort((a, b) => b[1].n - a[1].n || b[1].last.localeCompare(a[1].last))[0][0];
}

/** The closing in one month of a statement that closes on `day` (a short month closes on its last day). */
function closingIn(y: number, m: number, day: number): ISODate {
  const d = Math.min(day, lastDayOf(y, m));
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The last closing on or before `date` for a statement that closes on `day`. */
export function lastClosing(day: number, date: ISODate): ISODate {
  const [y, m] = date.split("-").map(Number);
  const here = closingIn(y, m, day);
  if (here <= date) return here;
  return m === 1 ? closingIn(y - 1, 12, day) : closingIn(y, m - 1, day);
}

/** The next closing on or after `today` for a statement that closes on `day`. */
export function nextClosing(day: number, today: ISODate): ISODate {
  let [y, m] = today.split("-").map(Number);
  for (let i = 0; i < 2; i++) {
    const date = closingIn(y, m, day);
    if (date >= today) return date;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return addDays(today, 31);
}

export interface CardTotals {
  owedCents: Cents;
  /** Cards with a known limit: what they owe, and their limits. */
  owedWithLimitCents: Cents;
  limitCents: Cents;
  useBps: number | null;
  withoutLimit: number;
}

export function cardTotals(cards: readonly { owedCents: Cents; limitCents: Cents | null }[]): CardTotals {
  const known = cards.filter((c) => c.limitCents && c.limitCents > 0);
  const owedWithLimitCents = sumCents(known.map((c) => c.owedCents));
  const limitCents = sumCents(known.map((c) => c.limitCents!));
  return {
    owedCents: sumCents(cards.map((c) => c.owedCents)),
    owedWithLimitCents,
    limitCents,
    useBps: cardUseBps(owedWithLimitCents, limitCents || null),
    withoutLimit: cards.length - known.length,
  };
}

export interface CashBuffer {
  /** Cash left once every card is paid off (negative: the cards owe more than the cash). */
  leftCents: Cents;
  /** Usual spending a day. */
  dailyCents: Cents | null;
  /** Whole days that left-over cash would cover at that rate; null when there's nothing to divide by. */
  days: number | null;
}

/**
 * "Are my cards covered?": cash minus what the cards owe, and how many days of usual spending that is. Spending is a
 * total over `spanDays` (card purchases included: the cards are already counted as owed, payments are transfers).
 */
export function cashBuffer(input: { cashCents: Cents; owedCents: Cents; spendCents: Cents; spanDays: number }): CashBuffer {
  const leftCents = input.cashCents - input.owedCents;
  const dailyCents = input.spanDays > 0 && input.spendCents > 0 ? divideCents(input.spendCents, input.spanDays) : null;
  const days = dailyCents && dailyCents > 0 ? (leftCents > 0 ? Math.floor(leftCents / dailyCents) : 0) : null;
  return { leftCents, dailyCents, days };
}
