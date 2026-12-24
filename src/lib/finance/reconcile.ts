/**
 * Reconciling a statement (Accounts → Statements): the statement's closing date and balance, the balance it opened
 * with, and the transactions it lists, ticked off until opening + ticked = closing to the cent. Then they're locked.
 * Plain module (browser + server, no db).
 */
import { addDays, diffDays, type ISODate } from "@/lib/dates";
import type { AccountClass } from "@/lib/db/schema/enums";
import { separateStatements } from "@/lib/import/overlap";
import { sumCents, type Cents } from "@/lib/money";

/** Accounts whose balance is the sum of their transactions: the ones a statement can be checked against. */
export const RECONCILE_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>(["checking", "savings", "cash", "credit_card"]);

/** Rows dated this many days after the closing date are offered too (posted late), unticked. */
export const AFTER_CLOSING_DAYS = 10;
/** Rows dated this many days before the period are offered too (a purchase printed on its own date), unticked. */
export const BEFORE_PERIOD_DAYS = 60;
/** A statement's period is at most this long (a yearly savings statement). */
export const MAX_PERIOD_DAYS = 366;
/** A statement can list at most this many transactions. */
export const MAX_STATEMENT_ROWS = 2000;

/**
 * A statement prints a card's balance as what's owed ("New balance $500.00"); the app stores it as the card's
 * contribution to net worth (−50000). Same for anything else that is owed. Never returns −0.
 */
export function printedToStored(cents: Cents, accountClass: AccountClass): Cents {
  return accountClass === "credit_card" ? 0 - cents || 0 : cents;
}
export const storedToPrinted = printedToStored;

/** What's left to explain: closing − (opening + the ticked rows). Zero = the statement adds up. */
export function difference(openingCents: Cents, closingCents: Cents, tickedCents: Cents[]): Cents {
  return closingCents - (openingCents + sumCents(tickedCents));
}

/** The same day of the next month, or that month's last day when it's shorter (Jan 31 → Feb 28). */
export function nextMonthSameDay(day: ISODate): ISODate {
  const [y, m, d] = day.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  // A month-end closing stays at month end (Feb 28 → Mar 31).
  const thisLast = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const nd = d === thisLast ? last : Math.min(d, last);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

/** The same day of the month before, or that month's last day when it's shorter (Mar 30 → Feb 28). */
export function previousMonthSameDay(day: ISODate): ISODate {
  const [y, m, d] = day.split("-").map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  // A month-end closing stays at month end (Feb 28 → Jan 31).
  const thisLast = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pd = d === thisLast ? last : Math.min(d, last);
  return `${py}-${String(pm).padStart(2, "0")}-${String(pd).padStart(2, "0")}`;
}

/** Where a statement closing on `closingDate` probably starts when nothing says: the day after the same day a month earlier. */
export function monthBefore(closingDate: ISODate): ISODate {
  return addDays(previousMonthSameDay(closingDate), 1);
}

/** A statement follows the one before it when that one closed at most this many days earlier (none missing between). */
export const FOLLOWS_WITHIN_DAYS = 40;

/**
 * The opening of a PDF statement whose import recorded none (imported before the import kept its balances, on a day
 * that already held the closing of the statement before it): the statement right before it, PDF or locked, closed the
 * day before it starts at the balance it opens with. Only when that closing balance is known and at most
 * FOLLOWS_WITHIN_DAYS earlier; null otherwise.
 */
export function openingFromPrevious(
  earlier: { closingDate: ISODate; closingCents: Cents | null }[],
  closingDate: ISODate,
): { periodStart: ISODate; openingCents: Cents } | null {
  let before: { closingDate: ISODate; closingCents: Cents | null } | undefined;
  for (const e of earlier) {
    if (e.closingDate >= closingDate) continue;
    if (!before || e.closingDate > before.closingDate || (e.closingDate === before.closingDate && before.closingCents === null)) before = e;
  }
  if (!before || before.closingCents === null || diffDays(closingDate, before.closingDate) > FOLLOWS_WITHIN_DAYS) return null;
  return { periodStart: addDays(before.closingDate, 1), openingCents: before.closingCents };
}

/**
 * The period a new statement probably covers: the day after the last locked one up to a month later, or last month
 * when there's none. Never past today.
 */
export function defaultPeriod(lastClosing: ISODate | null, today: ISODate): { periodStart: ISODate; closingDate: ISODate } {
  if (lastClosing) {
    const next = nextMonthSameDay(lastClosing);
    const closingDate = next > today ? today : next;
    return { periodStart: addDays(lastClosing, 1), closingDate: closingDate > lastClosing ? closingDate : addDays(lastClosing, 1) };
  }
  const firstOfThis = `${today.slice(0, 7)}-01`;
  const closingDate = addDays(firstOfThis, -1);
  return { periodStart: `${closingDate.slice(0, 7)}-01`, closingDate };
}

/** Where a row sits against the statement: before its period, in it, or after its closing date. */
export function rowPlace(date: ISODate, periodStart: ISODate, closingDate: ISODate): "before" | "in" | "after" {
  return date < periodStart ? "before" : date > closingDate ? "after" : "in";
}

/** The dates a statement may have, as a message, or null when they're fine. */
export function periodProblem(p: { periodStart: ISODate; closingDate: ISODate; today: ISODate; lastClosing: ISODate | null }): string | null {
  if (p.closingDate > p.today) return "The closing date is in the future.";
  if (p.periodStart > p.closingDate) return "The period starts after its closing date.";
  if (diffDays(p.closingDate, p.periodStart) >= MAX_PERIOD_DAYS) return "A statement covers a year at most.";
  if (p.lastClosing && p.closingDate <= p.lastClosing) return "It must close after the last locked statement.";
  // Statements follow each other: each starts the day after the last one closed (a skipped month is in the next one).
  if (p.lastClosing && p.periodStart !== addDays(p.lastClosing, 1)) return "It must start the day after the last locked statement closed.";
  return null;
}

/** The rows a statement may list: dated up to AFTER_CLOSING_DAYS past its closing date. */
export function lastRowDate(closingDate: ISODate): ISODate {
  return addDays(closingDate, AFTER_CLOSING_DAYS);
}

/** A transaction the reconcile view offers. */
export interface StatementRow {
  id: string;
  date: ISODate;
  amountCents: Cents;
  pending: boolean;
  /** The import it came in with, and that import's statement closing when it was a PDF statement. */
  batchId: string | null;
  pdfClosing: ISODate | null;
}

/**
 * Statements lock in order: the closing date of an older PDF statement that waits to be locked (after the last locked
 * one), which must be locked before the one closing on `closing`; null when none waits.
 */
export function waitingBefore(pdfClosings: ISODate[], lastClosing: ISODate | null, closing: ISODate): ISODate | null {
  const older = pdfClosings.filter((d) => d < closing && (!lastClosing || d > lastClosing)).sort();
  return older[0] ?? null;
}

/**
 * The rows ticked when the view opens: posted rows dated in the period, except those another PDF statement listed
 * (closing more than a week apart), plus every row of the PDF statement being locked, whatever its date (a card
 * statement prints a purchase on its own date). The person changes what doesn't fit.
 */
export function preTicked(rows: StatementRow[], p: { periodStart: ISODate; closingDate: ISODate; batchId: string | null }): string[] {
  return rows
    .filter((r) => {
      if (r.pending) return false;
      if (p.batchId && r.batchId === p.batchId) return true;
      return rowPlace(r.date, p.periodStart, p.closingDate) === "in" && !separateStatements(r.pdfClosing, p.closingDate);
    })
    .map((r) => r.id);
}
