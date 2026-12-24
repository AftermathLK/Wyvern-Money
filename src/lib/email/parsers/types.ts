import type { ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";

/**
 * What a bank alert says (plain module). Amounts are positive magnitudes; the kind says which way
 * the money went: a purchase leaves the card, a payment or a credit (refund) comes in. A statement
 * notice carries the balance it printed (what is owed, positive; a credit balance is negative).
 */
export type AlertKind = "purchase" | "payment" | "credit" | "statement";
export const TRANSACTION_KINDS: ReadonlySet<AlertKind> = new Set(["purchase", "payment", "credit"]);

export interface ParsedAlert {
  kind: AlertKind;
  last4: string;
  cardName: string | null;
  /** Purchases, payments and credits. */
  amountCents: Cents | null;
  /** The day it happened. A statement notice: its closing date when printed, else the latest day it can have closed. */
  date: ISODate | null;
  merchant: string | null;
  /** Statement notices. */
  balanceCents: Cents | null;
  minimumDueCents: Cents | null;
  dueDate: ISODate | null;
  /** The closing date a statement notice prints, if any (`statementDay` works out the rest). */
  closingDate?: ISODate | null;
}

/** One email as the parsers see it: decoded, with its HTML already turned into lines. */
export interface AlertEmail {
  fromAddress: string;
  fromDomain: string;
  subject: string;
  /** The plain-text part, normalized (may be empty). */
  text: string;
  /** The HTML part as lines (may be empty). */
  htmlText: string;
  /** When the email was sent (else received), in the household's timezone. */
  sentOn: ISODate;
}

export type ParseResult =
  | { status: "alert"; template: string; alert: ParsedAlert }
  | { status: "ignored"; template: string | null; reason: string }
  | { status: "unreadable"; template: string; reason: string };

export interface BankParser {
  /** Stable id stored with each card and message ("synchrony"). */
  bank: string;
  label: string;
  /** Sender domains (subdomains included) whose mail this parser reads. */
  domains: readonly string[];
  parse(email: AlertEmail): ParseResult;
}
