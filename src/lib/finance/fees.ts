/**
 * Bank fees and interest, found by their wording (no AI): Reports → Fees and the fee alert. Plain module (no db).
 *
 * A row counts when a person tagged it (`fee:<kind>`, or `fee:none` for "not a fee"), when its own text names a fee
 * ("NSF FEE", "INTEREST CHARGE ON PURCHASES"), or when the bank's feed files it under fees (Plaid's `BANK_FEES_*`).
 * Merchants' own "fees" (a gym's club fees, an annual membership somewhere) don't count: an account fee must name
 * nothing but the fee. Interest on a home loan is listed apart, so a mortgage doesn't drown out the rest.
 */
import type { AccountClass } from "@/lib/db/schema/enums";
import { sumCents, type Cents } from "@/lib/money";
import { debtOf, defaultDebtKind } from "./debt";

export const FEE_KINDS = ["interest", "late", "overdraft", "atm", "foreign", "account"] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

export const FEE_KIND_LABELS: Record<FeeKind, string> = {
  interest: "Interest",
  late: "Late fees",
  overdraft: "Overdraft and returned items",
  atm: "ATM fees",
  foreign: "Foreign transaction fees",
  account: "Account and card fees",
};

/** One fee, as the alert names it ("an overdraft fee"). */
export const FEE_KIND_NOUN: Record<FeeKind, string> = {
  interest: "interest charge",
  late: "late fee",
  overdraft: "overdraft fee",
  atm: "ATM fee",
  foreign: "foreign transaction fee",
  account: "account fee",
};

export const FEE_TAG_PREFIX = "fee:";
export const NOT_A_FEE_TAG = "fee:none";

/** A tag that decides a row's fee (`fee:atm`, `fee:none`): kept off tag lists and reports, like `tax:` tags. */
export function isFeeTag(tag: string): boolean {
  return tag.trim().toLowerCase().startsWith(FEE_TAG_PREFIX);
}

export function feeTagOf(kind: FeeKind | "none"): string {
  return `${FEE_TAG_PREFIX}${kind}`;
}

/** The row's own fee tag, if any: the last one wins. */
export function feeTagChoice(tags: readonly string[]): FeeKind | "none" | null {
  let out: FeeKind | "none" | null = null;
  for (const t of tags) {
    const v = t.trim().toLowerCase();
    if (!v.startsWith(FEE_TAG_PREFIX)) continue;
    const k = v.slice(FEE_TAG_PREFIX.length);
    if (k === "none" || (FEE_KINDS as readonly string[]).includes(k)) out = k as FeeKind | "none";
  }
  return out;
}

export interface FeeInput {
  description: string;
  payee: string;
  amountCents: Cents;
  accountClass: AccountClass;
  /** A mortgage or home equity line: its interest is listed apart. */
  homeLoan: boolean;
  providerCategory: string | null;
  tags: readonly string[];
}

export interface FeeMatch {
  kind: FeeKind;
  /** Interest on a home loan: listed apart, never in the fee total or an alert. */
  homeLoan: boolean;
  /** A fee given back (a reversal, waiver or rebate): it lowers the total. */
  reversal: boolean;
  by: "tag" | "wording" | "bank";
}

const LIABILITIES: ReadonlySet<AccountClass> = new Set<AccountClass>(["credit_card", "loan", "other_liability"]);

/** Lowercase words only: "NON-CHASE ATM FEE-WITH" → "non chase atm fee with". */
function words(s: string): string {
  return ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

const FEE_WORD = "(fee|fees|charge|charges|chg|penalty)";
const REVERSAL = /\b(revers(al|ed|e)|refund(ed)?|waive[dr]?|waiver|rebate[ds]?|reimburse(ment|d)?|courtesy|credit|adjustment)\b/;

const ATM = [new RegExp(`\\batm\\b.*\\b(${FEE_WORD.slice(1, -1)}|surcharge)\\b`), /\bsurcharge\b.*\batm\b/, new RegExp(`\\b${FEE_WORD}\\b.*\\batm\\b`)];
const OVERDRAFT = [
  new RegExp(`\\b(overdraft|overdrawn|od)\\b.*\\b${FEE_WORD}\\b`),
  new RegExp(`\\b(nsf|insufficient funds|non sufficient funds|nonsufficient funds|uncollected funds)\\b.*\\b${FEE_WORD}\\b`),
  new RegExp(`\\b${FEE_WORD}\\b.*\\b(nsf|insufficient funds|overdraft)\\b`),
  new RegExp(`\\b(returned|return|paid) (deposit )?(item|check|deposited item)\\b.*\\b${FEE_WORD}\\b`),
  /\b(extended|sustained|continuous) (overdraft|od)\b/,
];
const LATE = [
  new RegExp(`\\blate (payment |pmt |pay )?${FEE_WORD}\\b`),
  new RegExp(`\\b(past due|delinquency|returned payment|returned pmt|return pmt|returned check payment)\\b.*\\b${FEE_WORD}\\b`),
];
const FOREIGN = [
  new RegExp(
    `\\b(foreign|international|intl|int l|cross border|currency conversion|exchange rate|exch rate|exch rt|foreign exch|fx)\\b.*\\b${FEE_WORD}\\b`,
  ),
];
const INTEREST = [
  /\b(interest charges?|interest charged|interest chg|int charge|int chg|finance charges?|purchase interest|interest on (purchases|cash advances?|balance transfers?)|cash advance interest|balance transfer interest|minimum interest|periodic interest)\b/,
];
/** Bare "interest" (a card's or loan's own row): only an outflow on a card or loan. */
const BARE_INTEREST = /^ (purchase |cash advance |balance transfer |loan |mortgage |accrued |daily )?interest\b|\b(loan|mortgage|accrued) interest\b/;
const ACCOUNT = [
  new RegExp(
    `\\b(service|maintenance|maint|account|acct|monthly|annual|yearly|membership|minimum balance|min bal|low balance|inactivity|inactive|dormant|dormancy|paper statement|statement|stop payment|stop pmt|wire|wire transfer|incoming wire|outgoing wire|domestic wire|international wire|cash advance|balance transfer|excess withdrawal|excessive withdrawal|excess transaction|excessive transaction|excess activity|early closing|early closure|account closing|cashier s check|cashiers check|official check|legal process|garnishment|research|photocopy|card replacement|replacement card|expedited card|expedited delivery|rush delivery) ${FEE_WORD}\\b`,
  ),
];
/**
 * Words an account fee's own text may hold. Anything else is a merchant's name ("PLANET FITNESS ANNUAL FEE",
 * "TICKETMASTER SERVICE FEE"): a merchant's fee is a purchase there, not a bank fee.
 */
const ACCOUNT_WORDS = new Set(
  (
    "service maintenance maint account acct monthly annual yearly membership minimum min balance bal low inactivity inactive dormant " +
    "dormancy paper statement stmt stop payment pmt wire transfer incoming outgoing domestic international intl cash advance excess " +
    "excessive withdrawal withdrawals transaction transactions activity early closing closure cashier cashiers official check legal " +
    "process garnishment research photocopy card replacement expedited rush delivery fee fees charge charges chg penalty svc srv " +
    "period ending end cycle for the of on at from to in a an per date checking chk chkg savings sav money market mm debit credit ach " +
    "online bank banking assessed waived reversal reversed reverse refund refunded rebate courtesy adjustment " +
    "jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december"
  ).split(" "),
);

function onlyFeeWords(description: string): boolean {
  return words(description)
    .trim()
    .split(" ")
    .every((w) => !w || w.length <= 2 || /\d/.test(w) || ACCOUNT_WORDS.has(w));
}

const any = (patterns: RegExp[], ...texts: string[]) => texts.some((t) => patterns.some((p) => p.test(t)));

/** The kind its wording names, if any. Checked in this order: "FOREIGN ATM FEE" is an ATM fee. */
function wordingKind(i: FeeInput, outflow: boolean): FeeKind | null {
  const d = words(i.description);
  const p = words(i.payee);
  if (any(ATM, d, p)) return "atm";
  if (any(OVERDRAFT, d, p)) return "overdraft";
  if (any(LATE, d, p)) return "late";
  if (any(FOREIGN, d, p)) return "foreign";
  if (any(INTEREST, d, p)) return "interest";
  if (outflow && LIABILITIES.has(i.accountClass) && (BARE_INTEREST.test(d) || BARE_INTEREST.test(p))) return "interest";
  if (any(ACCOUNT, d) && onlyFeeWords(i.description)) return "account";
  if (any(ACCOUNT, p) && onlyFeeWords(i.payee)) return "account";
  return null;
}

/** Plaid's `BANK_FEES_*` categories. */
function bankKind(category: string | null): FeeKind | null {
  const c = (category ?? "").toUpperCase();
  if (!c.startsWith("BANK_FEES")) return null;
  if (c.includes("ATM")) return "atm";
  if (c.includes("FOREIGN")) return "foreign";
  if (c.includes("OVERDRAFT") || c.includes("INSUFFICIENT")) return "overdraft";
  if (c.includes("INTEREST")) return "interest";
  if (c.includes("LATE")) return "late";
  return "account";
}

/** Whether a row is a fee, and which. Callers leave out transfers and excluded rows. */
export function detectFee(i: FeeInput): FeeMatch | null {
  if (i.amountCents === 0) return null;
  const outflow = i.amountCents < 0;
  const match = (kind: FeeKind, by: FeeMatch["by"]): FeeMatch => ({ kind, homeLoan: kind === "interest" && i.homeLoan, reversal: !outflow, by });

  const tag = feeTagChoice(i.tags);
  if (tag === "none") return null;
  if (tag) return match(tag, "tag");

  const kind = wordingKind(i, outflow);
  // Money back needs words that say so: "INTEREST PAYMENT" into savings is income, not a fee given back.
  if (kind && (outflow || REVERSAL.test(words(i.description)) || REVERSAL.test(words(i.payee)))) return match(kind, "wording");
  const bank = bankKind(i.providerCategory);
  if (bank) return match(bank, "bank");
  return null;
}

/** What a fee cost: a charge counts up, a fee given back counts down. */
export function feeCost(amountCents: Cents): Cents {
  return amountCents === 0 ? 0 : -amountCents;
}

/**
 * A loan whose interest is listed apart: a mortgage, or a home equity line. The person's own debt details win,
 * else the feed's subtype or the account's name says so ("line of credit" alone isn't a home loan here).
 */
export function isHomeLoan(a: { accountClass: AccountClass; subtype: string | null; name: string; customName?: string | null; metadata: unknown }): boolean {
  if (a.accountClass !== "loan" && a.accountClass !== "other_liability") return false;
  const typed = debtOf(a.metadata)?.kind;
  if (typed) return typed === "mortgage" || typed === "heloc";
  const kind = defaultDebtKind(a.accountClass, a.subtype, a.customName || a.name);
  if (kind === "mortgage") return true;
  return kind === "heloc" && /home equity|heloc/i.test(`${a.subtype ?? ""} ${a.customName || a.name}`);
}

/**
 * Text Postgres can pre-filter rows with (`~*`, no word boundaries): every row `detectFee` finds by wording holds
 * one of these. Tags and bank categories are matched apart.
 */
export const FEE_SQL_PREFILTER = "fee|charge|chg|interest|penalty|surcharge";

// -------------------------------------------------------------------------------------------------
// The report
// -------------------------------------------------------------------------------------------------

export interface FeeItem {
  transactionId: string;
  date: string;
  accountId: string;
  payee: string;
  amountCents: Cents;
  kind: FeeKind;
  homeLoan: boolean;
  reversal: boolean;
  by: FeeMatch["by"];
}

export interface FeeKindTotal {
  kind: FeeKind;
  /** Charged minus given back. */
  costCents: Cents;
  charges: number;
  reversals: number;
  last: string | null;
}

export interface FeeSummary {
  /** Every fee and interest charge but a home loan's interest. */
  totalCents: Cents;
  byKind: FeeKindTotal[];
  /** One cell per month of the range (the same order), home loan interest left out. */
  byMonth: Cents[];
  byAccount: { accountId: string; costCents: Cents; count: number }[];
  homeLoan: { costCents: Cents; count: number; byMonth: Cents[] };
  count: number;
}

/** Totals for the fee report: kinds in their fixed order, accounts by cost. */
export function feeSummary(items: readonly FeeItem[], months: readonly string[]): FeeSummary {
  const monthIndex = new Map(months.map((m, i) => [m, i]));
  const fees = items.filter((i) => !i.homeLoan);
  const home = items.filter((i) => i.homeLoan);
  const cells = (list: readonly FeeItem[]) => {
    const out = months.map(() => 0);
    for (const it of list) {
      const at = monthIndex.get(it.date.slice(0, 7));
      if (at !== undefined) out[at] += feeCost(it.amountCents);
    }
    return out;
  };
  const byKind: FeeKindTotal[] = [];
  for (const kind of FEE_KINDS) {
    const list = fees.filter((i) => i.kind === kind);
    if (!list.length) continue;
    byKind.push({
      kind,
      costCents: sumCents(list.map((i) => feeCost(i.amountCents))),
      charges: list.filter((i) => !i.reversal).length,
      reversals: list.filter((i) => i.reversal).length,
      last: list.reduce<string | null>((m, i) => (!m || i.date > m ? i.date : m), null),
    });
  }
  const accounts = new Map<string, { costCents: Cents; count: number }>();
  for (const it of fees) {
    const a = accounts.get(it.accountId) ?? { costCents: 0, count: 0 };
    a.costCents += feeCost(it.amountCents);
    a.count++;
    accounts.set(it.accountId, a);
  }
  return {
    totalCents: sumCents(fees.map((i) => feeCost(i.amountCents))),
    byKind,
    byMonth: cells(fees),
    byAccount: [...accounts].map(([accountId, a]) => ({ accountId, ...a })).sort((x, y) => y.costCents - x.costCents || x.accountId.localeCompare(y.accountId)),
    homeLoan: { costCents: sumCents(home.map((i) => feeCost(i.amountCents))), count: home.length, byMonth: cells(home) },
    count: fees.length,
  };
}
