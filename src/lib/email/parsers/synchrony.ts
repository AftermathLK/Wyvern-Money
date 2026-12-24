import { addDays, type ISODate } from "@/lib/dates";
import { parseCsvAmountToCents, type Cents } from "@/lib/money";
import { cleanName, dateToken, labelValue, lastFour, moneyToken } from "../text";
import type { AlertEmail, AlertKind, BankParser, ParsedAlert, ParseResult } from "./types";

/**
 * Synchrony Bank (store cards for many retailers, PayPal Credit…). Its servicing mail is read
 * from `servicing.synchrony.com` and the older `mail.synchronybank.com`; `emails.synchrony.com` is
 * marketing only. The templates read (structure only, values made up in the tests):
 *
 * - "Your <card> payment has processed": Payment Amount, Processed Date, Account ending in.
 * - "Your <card> monthly statement is ready to view online": Your Balance, Minimum Payment Due,
 *   Payment Due Date, Account ending in. No closing date, and the email comes days after it.
 * - Automatic-payment reminders, "You Scheduled a Payment.", due-date changes: nothing to record.
 *
 * Purchase and refund alerts (Synchrony sends them only when turned on) are read by their common
 * shapes ("Amount: …", "A purchase of $X at Y on DATE"), not yet checked against one of its own.
 */

/** About ten million dollars: anything bigger is a misread. */
const MAX_CENTS = 1_000_000_000;

/**
 * Synchrony's card agreements: "Your due date is at least 23 days after the close of each billing cycle", so a statement
 * closed no later than this many days before the due date it prints.
 */
const CLOSE_TO_DUE_DAYS = 23;

const MARKETING_DOMAINS = ["emails.synchrony.com"];

const PAYMENT_SUBJECT = /^your (.+?) payment (?:has been|has|was) processed/i;
const STATEMENT_SUBJECT = /^your (.+?) (?:monthly )?statement is (?:now )?(?:ready|available)/i;
const OLD_STATEMENT_SUBJECT = /^(?:your )?statement(?: for (?:your )?(.+?))? is (?:now )?available online/i;
const CREDIT_SUBJECT = /\b(refund|return|credit (?:posted|applied|issued))\b/i;
const PURCHASE_SUBJECT = /\b(purchase|transaction|charge)\b/i;
const IGNORED_SUBJECTS: [RegExp, string][] = [
  [/automatic payment\b.*\b(will process|is scheduled|coming up)/i, "Automatic payment reminder."],
  [/^you scheduled a payment/i, "Scheduled payment: the processed notice records it."],
  [/\bdue date\b.*\b(updated|changed)\b/i, "Due date change."],
  [/^reminder\b/i, "Reminder."],
];

/**
 * Emails that name a purchase nobody should record. A declined one moved no money. One that asks about a charge
 * ("Did you make this purchase?") may be a thief's, or held: when the subject says so it is left alone, and when only
 * the text does it counts as unreadable, so the person is told instead of a real purchase going missing quietly.
 */
const DECLINED_SUBJECT =
  /\b(?:declin(?:e|ed|ing)|denied|rejected|blocked|refused|unsuccessful|not\s+(?:approved|authorized|processed|completed)|(?:could\s*not|couldn['’]t|cannot|can['’]t|unable\s+to)\s+(?:be\s+)?(?:approved?|authorized?|processe?d?|completed?)|(?:did\s+not|didn['’]t)\s+go\s+through)\b/i;
const QUESTIONED_SUBJECT =
  /\b(?:suspicious|unusual|unrecognized|unauthorized|fraud\w*|did\s+you|do\s+you\s+recognize|(?:was|is)\s+(?:this|that|it)\s+you|(?:verify|confirm|review)\s+(?:an?|the|this|these|your|recent))\b/i;
const UNDONE_SUBJECT = /\b(?:cancell?ed|reversed|voided|disput(?:e|ed|es|ing))\b/i;

const DECLINED_TEXT = [
  /\b(?:was|were|been|is)\s+(?:\w+ly\s+)?(?:declined|denied|rejected|blocked|refused)\b/gi,
  /\b(?:(?:was|were)(?:\s+not|n['’]t)|not\s+been)\s+(?:approved|authorized)\b(?!\s+by\s+you)/gi,
  /\b(?:could\s*not|couldn['’]t|cannot|can['’]t|unable\s+to)\s+be\s+(?:approved|authorized|processed|completed)\b/gi,
  /\b(?:could\s*not|couldn['’]t|cannot|can['’]t|unable\s+to)\s+(?:approve|authorize|process|complete)\s+(?:your|this|the|a)\s+(?:\w+\s+)?(?:purchase|transaction|charge)\b/gi,
  /\bwe(?:['’]ve|\s+have)?\s+(?:had\s+to\s+(?:decline|block)|declined|denied|rejected|blocked|refused|did\s+not\s+approve|didn['’]t\s+approve)\b/gi,
  /\b(?:did\s+not|didn['’]t)\s+go\s+through\b/gi,
];
/** A heading or a labelled row: "Transaction declined", "Declined amount: $12.34", "Reason for decline". */
const DECLINED_LINE =
  /^(?:(?:transaction|purchase|charge|card)\s+declined\W*$|declined(?:\s+(?:transaction|purchase|charge))?\W*$|declined\s+(?:\w+\s+)?amount\b|decline\s+reason\b|reason\s+(?:for\s+)?declined?\b)/im;
/** "If a purchase was declined, call us" is advice, not news about this one. */
const CONDITIONAL = /\b(?:if|when|whenever|unless|should|might|may\s+(?:be|have)|any|every)\b/i;
const QUESTIONED_TEXT = [
  /\bdid\s+you\s+(?:\w+\s+){0,6}?(?:make|authorize|attempt|try)\b[^.?!]{0,120}\?/i,
  /\bdo\s+you\s+recognize\s+(?:this|the|these)\b/i,
  /\b(?:was|is)\s+(?:this|that|it)\s+you\s*\?/i,
  /\bwe(?:['’]ve|\s+have)?\s+(?:noticed|detected|identified|flagged|spotted)\b[^.?!]{0,80}\b(?:suspicious|unusual|unauthorized|fraud)/i,
  /\breply\s+(?:with\s+)?["'“‘]?(?:yes|no)\b/i,
];

const DECLINED_REASON = "Declined: no money moved.";
const QUESTIONED_REASON = "Asks whether a charge was yours, so it wasn't recorded. If it was, add it by hand or import the statement.";

function saysDeclined(body: string): boolean {
  if (DECLINED_LINE.test(body)) return true;
  if (/^(?:declined|denied|rejected|blocked|refused|not approved)\b/i.test(labelValue(body, ["Transaction Status", "Purchase Status", "Status"]) ?? "")) return true;
  // A plain-text part may wrap in the middle of a sentence.
  const flat = body.replace(/\n/g, " ");
  return DECLINED_TEXT.some((re) =>
    [...flat.matchAll(re)].some((m) => {
      const before = flat.slice(Math.max(0, m.index - 200), m.index).split(/[.!?|]\s/).at(-1) ?? "";
      return !CONDITIONAL.test(before);
    }),
  );
}

/** "A purchase of $12.34 was made at Store Name on 03/14/2026" and similar sentences, up to the end of the line. */
const PURCHASE_SENTENCE =
  /\b(?:purchase|transaction|charge)\s+(?:of|for)\s+(\$?\s*[\d,]+\.\d{2})\s+(?:was\s+(?:made|authorized|approved)\s+)?(?:at|with|to)\s+(.+)$/im;
const ON_DATE = String.raw`\s+on\s+([a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})\b`;
const STORE_END = new RegExp(`[.,]?${ON_DATE}|[.,!?](?=\\s|$)`, "gi");
/** A dot after these is part of the name ("St. Example Books"), as is the comma in "Example, Inc". */
const TITLE_BEFORE_DOT = /\b(?:st|ste|dr|mt|ft|mr|mrs|ms)$/i;
const COMPANY_AFTER_COMMA = /^,\s+(?:inc|llc|ltd|co|corp)\b/i;

/** The store and the date in the rest of a purchase sentence. A dot inside a name ("Example.com") doesn't end it. */
function storeAndDate(rest: string): { store: string; date: string | null } {
  for (const m of rest.matchAll(STORE_END)) {
    const store = rest.slice(0, m.index);
    if (m[1]) return { store, date: m[1] };
    if (m[0] === "." && TITLE_BEFORE_DOT.test(store)) continue;
    if (m[0] === "," && COMPANY_AFTER_COMMA.test(rest.slice(m.index))) continue;
    return { store, date: null };
  }
  return { store: rest, date: null };
}

const bodiesOf = (e: AlertEmail) => [e.text, e.htmlText].filter((b) => b.trim().length > 0);

function magnitude(token: string | null): Cents | null {
  if (!token) return null;
  const c = parseCsvAmountToCents(token);
  return c === null ? null : Math.abs(c);
}

/** A printed card balance: what is owed is positive; "-$5.00", "($5.00)" or "$5.00 CR" is a credit. */
function printedBalance(token: string | null): Cents | null {
  if (!token) return null;
  const c = magnitude(token);
  if (c === null) return null;
  return /CR$|^\(|^-|^\$-/i.test(token) ? -c : c;
}

const within = (d: ISODate, from: ISODate, to: ISODate) => d >= from && d <= to;

function alert(kind: AlertKind, last4: string, cardName: string | null, fields: Partial<ParsedAlert>): ParsedAlert {
  return {
    kind,
    last4,
    cardName,
    amountCents: null,
    date: null,
    merchant: null,
    balanceCents: null,
    minimumDueCents: null,
    dueDate: null,
    ...fields,
  };
}

function readPayment(e: AlertEmail, cardName: string | null): ParseResult {
  const template = "synchrony.payment";
  for (const body of bodiesOf(e)) {
    const amount = magnitude(moneyToken(labelValue(body, ["Payment Amount", "Amount Paid", "Amount"])));
    const date = dateToken(labelValue(body, ["Processed Date", "Payment Date", "Date Processed", "Posted Date"]));
    const last4 = lastFour(body);
    if (amount === null || !date || !last4) continue;
    if (amount <= 0 || amount > MAX_CENTS) return { status: "unreadable", template, reason: "The payment amount doesn't look right." };
    if (!within(date, addDays(e.sentOn, -45), addDays(e.sentOn, 1))) {
      return { status: "unreadable", template, reason: "The payment date is far from when the email was sent." };
    }
    return { status: "alert", template, alert: alert("payment", last4, cardName, { amountCents: amount, date }) };
  }
  return { status: "unreadable", template, reason: "Couldn't find the payment amount, date and card." };
}

function readStatement(e: AlertEmail, cardName: string | null): ParseResult {
  const template = "synchrony.statement";
  for (const body of bodiesOf(e)) {
    const balance = printedBalance(moneyToken(labelValue(body, ["Your Balance", "New Balance", "Statement Balance", "Current Balance"])));
    const last4 = lastFour(body);
    if (balance === null || !last4) continue;
    if (Math.abs(balance) > MAX_CENTS) return { status: "unreadable", template, reason: "The statement balance doesn't look right." };
    const minimumDue = magnitude(moneyToken(labelValue(body, ["Minimum Payment Due", "Minimum Payment", "Minimum Due"])));
    const due = dateToken(labelValue(body, ["Payment Due Date", "Due Date"]));
    const dueDate = due && within(due, addDays(e.sentOn, -5), addDays(e.sentOn, 75)) ? due : null;
    const printed = dateToken(labelValue(body, ["Statement Closing Date", "Closing Date", "Statement Date", "Statement End Date"]));
    const closingDate = printed && within(printed, addDays(e.sentOn, -45), e.sentOn) ? printed : null;
    const latest = dueDate ? addDays(dueDate, -CLOSE_TO_DUE_DAYS) : e.sentOn;
    const date = closingDate ?? (latest < e.sentOn ? latest : e.sentOn);
    return {
      status: "alert",
      template,
      alert: alert("statement", last4, cardName, { balanceCents: balance, minimumDueCents: minimumDue, dueDate, closingDate, date }),
    };
  }
  return { status: "unreadable", template, reason: "Couldn't find the statement balance and card." };
}

function readCharge(e: AlertEmail, kind: "purchase" | "credit"): ParseResult {
  const template = `synchrony.${kind}`;
  const bodies = bodiesOf(e);
  if (bodies.some(saysDeclined)) return { status: "ignored", template, reason: DECLINED_REASON };
  if (bodies.some((b) => QUESTIONED_TEXT.some((re) => re.test(b.replace(/\n/g, " "))))) {
    return { status: "unreadable", template, reason: QUESTIONED_REASON };
  }
  for (const body of bodies) {
    const last4 = lastFour(body);
    if (!last4) continue;
    const sentence = PURCHASE_SENTENCE.exec(body);
    const said = sentence ? storeAndDate(sentence[2]) : null;
    const amountLabels = kind === "purchase" ? ["Purchase Amount", "Transaction Amount", "Amount"] : ["Credit Amount", "Refund Amount", "Amount"];
    const amount = magnitude(moneyToken(labelValue(body, amountLabels))) ?? magnitude(moneyToken(sentence?.[1] ?? null));
    const merchant = cleanName(labelValue(body, ["Merchant Name", "Merchant", "Description", "Location"]) ?? said?.store, 120);
    const date = dateToken(labelValue(body, ["Transaction Date", "Purchase Date", "Credit Date", "Date"])) ?? dateToken(said?.date ?? null) ?? e.sentOn;
    if (amount === null) continue;
    if (amount <= 0 || amount > MAX_CENTS) return { status: "unreadable", template, reason: "The amount doesn't look right." };
    if (!within(date, addDays(e.sentOn, -45), addDays(e.sentOn, 1))) {
      return { status: "unreadable", template, reason: "The date is far from when the email was sent." };
    }
    return { status: "alert", template, alert: alert(kind, last4, null, { amountCents: amount, date, merchant }) };
  }
  return { status: "unreadable", template, reason: "Couldn't find the amount and card." };
}

export const synchronyParser: BankParser = {
  bank: "synchrony",
  label: "Synchrony",
  domains: ["synchrony.com", "synchronybank.com"],
  parse(e) {
    if (MARKETING_DOMAINS.some((d) => e.fromDomain === d || e.fromDomain.endsWith(`.${d}`))) {
      return { status: "ignored", template: null, reason: "Marketing." };
    }
    const subject = e.subject.replace(/\s+/g, " ").trim();
    let m = PAYMENT_SUBJECT.exec(subject);
    if (m) return readPayment(e, cleanName(m[1]));
    m = STATEMENT_SUBJECT.exec(subject) ?? OLD_STATEMENT_SUBJECT.exec(subject);
    if (m) return readStatement(e, cleanName(m[1]));
    for (const [re, reason] of IGNORED_SUBJECTS) if (re.test(subject)) return { status: "ignored", template: null, reason };
    const credit = CREDIT_SUBJECT.test(subject);
    if (credit || PURCHASE_SUBJECT.test(subject)) {
      if (DECLINED_SUBJECT.test(subject)) return { status: "ignored", template: null, reason: DECLINED_REASON };
      if (QUESTIONED_SUBJECT.test(subject)) return { status: "ignored", template: null, reason: QUESTIONED_REASON };
      if (!credit && UNDONE_SUBJECT.test(subject)) {
        return { status: "unreadable", template: "synchrony.purchase", reason: "It's about a charge that was cancelled, reversed or disputed: nothing recorded." };
      }
      return readCharge(e, credit ? "credit" : "purchase");
    }
    return { status: "ignored", template: null, reason: "Not a payment, purchase or statement notice." };
  },
};
