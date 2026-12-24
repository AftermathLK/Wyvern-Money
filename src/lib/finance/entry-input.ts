import { addDays, isISODate, type ISODate } from "@/lib/dates";
import { parseMoneyToCents, type Cents } from "@/lib/money";

/**
 * What a person types into the transaction form, checked the same way in the browser and in the
 * server action (plain module, no server imports).
 */

export type EntryDirection = "out" | "in";

/** Signed cents of a typed amount: money out is negative. Null unless a valid amount above zero. */
export function entryAmountCents(input: string, direction: EntryDirection): Cents | null {
  if (/[()]/.test(input)) return null;
  const cents = parseMoneyToCents(input);
  if (cents === null || cents === 0) return null;
  const abs = Math.abs(cents);
  return direction === "out" ? -abs : abs;
}

/** How far back an entry may go (about twenty years). */
export const ENTRY_MAX_AGE_DAYS = 7305;

/** Why a date can't take an entry, or null. `today` is the household's. */
export function entryDateProblem(date: string, today: ISODate): string | null {
  if (!isISODate(date)) return "Enter a date.";
  if (date > today) return "The date can't be in the future.";
  if (date < addDays(today, -ENTRY_MAX_AGE_DAYS)) return "That date is too far back.";
  return null;
}
