import { diffDays, type ISODate } from "@/lib/dates";
import type { AccountClass, CategorizedBy } from "@/lib/db/schema";
import { inactiveReason } from "@/lib/finance/account-state";
import { lastClosing } from "@/lib/finance/cards";
import { DEBT_CLASSES } from "@/lib/finance/debt";
import { entryMovesBalance } from "@/lib/finance/manual-entries";
import type { Cents } from "@/lib/money";
import type { ParsedAlert } from "./parsers/types";

/**
 * What a bank alert becomes (plain module, pure). A purchase, payment or credit is one posted
 * transaction with `external_id = email:<key>`, so no sync or import touches it and Data coverage
 * counts it as "from email alerts"; a statement notice is a balance (`source = 'email'`). A
 * statement import later confirms the rows it also lists (status `reconciled`) instead of adding
 * them twice.
 */

export const EMAIL_ID_PREFIX = "email:";
export const EMAIL_BALANCE_SOURCE = "email";
/** Days either side of an alert's date in which an existing row with its amount is the same one. */
export const EMAIL_DUPLICATE_DAYS = 3;
/** A closing the app knows of otherwise is this notice's only when it lies at most this long before the latest day the email allows. */
export const STATEMENT_NOTICE_DAYS = 7;

export const isEmailAlertRow = (externalId: string) => externalId.startsWith(EMAIL_ID_PREFIX);
export const emailExternalId = (messageKey: string) => `${EMAIL_ID_PREFIX}${messageKey.slice(0, 40)}`;

/** The stored amount: a purchase leaves the account, a payment or a credit comes in. */
export function alertAmountCents(a: Pick<ParsedAlert, "kind" | "amountCents">): Cents | null {
  if (a.amountCents === null || a.amountCents <= 0) return null;
  if (a.kind === "purchase") return -a.amountCents;
  if (a.kind === "payment" || a.kind === "credit") return a.amountCents;
  return null;
}

/** What the transaction is called until a statement names it. */
export function alertDescription(a: Pick<ParsedAlert, "kind" | "merchant">, bankLabel: string): string {
  if (a.kind === "payment") return `${bankLabel} payment received`;
  if (a.merchant) return a.merchant;
  return a.kind === "credit" ? `${bankLabel} credit` : `${bankLabel} purchase`;
}

/** A statement's printed balance as the account holds it: what a card owes is negative. */
export function statementBalanceCents(accountClass: AccountClass, printedCents: Cents): Cents {
  return DEBT_CLASSES.has(accountClass) ? -printedCents : printedCents;
}

/**
 * The day a statement notice's balance belongs to: the day the statement closed, not the day the email came. What was bought
 * in between isn't in that balance and comes on top of it. A printed closing date wins. Without one `alert.date` is the
 * latest day it can have closed, and what is known of the card narrows it down: a statement imported here that closed
 * just before, else the card's usual closing day.
 */
export function statementDay(
  alert: Pick<ParsedAlert, "date" | "closingDate">,
  card: { closings: readonly ISODate[]; closingDay: number | null },
): ISODate | null {
  const latest = alert.date;
  if (alert.closingDate || !latest) return alert.closingDate ?? null;
  const near = (d: ISODate) => d <= latest && diffDays(latest, d) <= STATEMENT_NOTICE_DAYS;
  const imported = card.closings.filter(near).sort().at(-1);
  if (imported) return imported;
  const usual = card.closingDay ? lastClosing(card.closingDay, latest) : null;
  return usual && near(usual) ? usual : latest;
}

/**
 * Why alerts can't go to this account, or null when they can: a manual cash or card account (its
 * balance moves with what it records), not archived, not a merged feed.
 */
export function cardAccountProblem(account: {
  provider: string;
  accountClass: AccountClass;
  isArchived: boolean;
  mergedIntoId: string | null;
}): string | null {
  const reason = inactiveReason(account);
  if (reason === "archived") return "That account is archived.";
  if (reason === "merged") return "That account is a feed merged into another one.";
  if (!entryMovesBalance(account)) {
    return "Alerts go to manual checking, savings, cash or card accounts. A synced account already gets these from its bank.";
  }
  return null;
}

/**
 * Whether a statement row confirms this transaction: an alert row no statement has confirmed yet
 * (posted, in no import), in the row's account, with its amount, dated within
 * `EMAIL_DUPLICATE_DAYS` of it.
 */
export function confirmableAlert(
  tx: { accountId: string; externalId: string; status: string; importBatchId: string | null; amountCents: Cents; date: ISODate },
  row: { accountId: string; amountCents: Cents; date: ISODate },
): boolean {
  return (
    isEmailAlertRow(tx.externalId) &&
    tx.status === "posted" &&
    tx.importBatchId === null &&
    tx.accountId === row.accountId &&
    tx.amountCents === row.amountCents &&
    Math.abs(diffDays(tx.date, row.date)) <= EMAIL_DUPLICATE_DAYS
  );
}

/** An alert row as it was before a statement confirmed it, kept with the import so Undo restores it. */
export interface ConfirmedAlert {
  id: string;
  rawDescription: string;
  payee: string;
  merchantKey: string | null;
  categoryId: string | null;
  categorizedBy: CategorizedBy;
  needsReview: boolean;
}

/** Who read an alert: the inbox's person and the card it was for. */
export interface AlertReader {
  userId: string;
  bank: string | null;
  last4: string | null;
}

/**
 * Whether an earlier alert that matched (or created) a row keeps it from this alert. The same inbox's
 * alerts are separate purchases, so its match keeps the row. Another member's alert for the same card
 * may be this very purchase (both get the card's alerts), so it leaves the row open; one for another
 * card is another purchase, so it keeps the row.
 */
export function claimKeepsRow(claim: AlertReader, me: AlertReader): boolean {
  if (claim.userId === me.userId) return true;
  return !(claim.bank && claim.last4 && claim.bank === me.bank && claim.last4 === me.last4);
}

export interface ExistingRow {
  id: string;
  date: ISODate;
  amountCents: Cents;
  merchantKey: string | null;
}

/**
 * The row already in the account that this alert reports, if any: same amount, dated within
 * `EMAIL_DUPLICATE_DAYS`, not claimed by another alert; the same day first, then the nearest, a
 * matching merchant preferred.
 */
export function pickDuplicate(
  alert: { date: ISODate; amountCents: Cents; merchantKey: string | null },
  rows: readonly ExistingRow[],
  claimed: ReadonlySet<string>,
): ExistingRow | null {
  const near = rows.filter(
    (r) => !claimed.has(r.id) && r.amountCents === alert.amountCents && Math.abs(diffDays(r.date, alert.date)) <= EMAIL_DUPLICATE_DAYS,
  );
  if (!near.length) return null;
  const gap = (r: ExistingRow) => Math.abs(diffDays(r.date, alert.date));
  const sameMerchant = (r: ExistingRow) => !!alert.merchantKey && r.merchantKey === alert.merchantKey;
  return [...near].sort((a, b) => gap(a) - gap(b) || Number(sameMerchant(b)) - Number(sameMerchant(a)) || a.id.localeCompare(b.id))[0];
}
