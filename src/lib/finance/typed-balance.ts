import type { AccountClass } from "@/lib/db/schema/enums";
import { centsToDecimalString, formatCents, parseMoneyToCents, type Cents } from "@/lib/money";
import { accountSide, LIABILITY_CLASSES } from "./duplicates";

/**
 * A balance a person types, checked the same way in the browser and in the server actions (plain module). On a debt
 * they type what is owed (500.00, stored as −50000), and a minus is a credit balance: the bank owes them. On anything
 * else the sign is the balance's own: a minus on a checking account is an overdraft. Never returns −0.
 */
export function typedToBalance(typed: Cents, accountClass: AccountClass): Cents {
  return LIABILITY_CLASSES.has(accountClass) ? 0 - typed : typed || 0;
}

/** The other way round: what the box shows for a stored balance. */
export const balanceToTyped = typedToBalance;

/**
 * Whether a hand-kept balance turns its sign when its account changes from something owned to something owed, or back: the
 * $12,000 shown on a car loan entered as an asset is $12,000 owed once it is a loan. One already below zero on an asset
 * (or a credit balance on a debt) has the sign its new side needs, and stays.
 */
export function sideChangeTurnsSign(cents: Cents, from: AccountClass, to: AccountClass): boolean {
  if (accountSide(from) === accountSide(to)) return false;
  return LIABILITY_CLASSES.has(to) ? cents > 0 : cents < 0;
}

/** The box's text with its sign turned: the number keypad on phones has no minus key. */
export function flipTypedSign(text: string): string {
  const s = text.trim();
  if (s.startsWith("-")) return s.slice(1).trimStart();
  if (/^(\d|\.|$)/.test(s)) return `-${s}`;
  const cents = parseMoneyToCents(s);
  return cents === null ? s : centsToDecimalString(0 - cents);
}

const CASH: ReadonlySet<AccountClass> = new Set<AccountClass>(["checking", "savings", "cash"]);

/** What a minus in the box means, in words; null while there is none (or no amount yet). */
export function minusMeaning(text: string, accountClass: AccountClass, currency?: string): string | null {
  const cents = parseMoneyToCents(text);
  if (cents === null || cents >= 0) return null;
  const amount = formatCents(-cents, { currency });
  if (LIABILITY_CLASSES.has(accountClass)) return `A credit balance: you are owed ${amount}.`;
  return CASH.has(accountClass) ? `Overdrawn by ${amount}.` : `Below zero: takes ${amount} off your net worth.`;
}
