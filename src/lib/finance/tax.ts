/**
 * The yearly tax summary (plain module: browser + server). US tax lines: which money lands where, and
 * how a year adds up. Integer cents throughout; nothing here is tax advice or a tax calculation, only
 * the household's own figures gathered by where a person said they belong.
 *
 * A row lands on a line by, in order:
 *  1. a `tax:<line>` tag on the transaction (`tax:none` keeps it out), which also counts a transfer;
 *  2. for an income row in a taxable investment account, its feed type (dividend, interest, capital
 *     gain distribution), whatever its category;
 *  3. its category's tax line (a split's own lines each by their category); a combined interest and
 *     dividends category goes by what the payee says it is.
 * A category places income only from cash and taxable investment accounts (retirement accounts aren't
 * taxed when earned), and money paid out (taxes, deductions) from those and credit cards; a loan
 * account's rows mirror a payment made from elsewhere and never count. Transfers and rows a category
 * can't place are left out unless tagged; excluded rows always are.
 */
import type { AccountClass, TaxLine } from "@/lib/db/schema";
import type { ISODate } from "@/lib/dates";
import { sumCents, type Cents } from "@/lib/money";

export type TaxSection = "income" | "paid" | "deductions";

export interface TaxLineInfo {
  label: string;
  section: TaxSection;
  /** Where the figure goes, in a few words. */
  form: string;
  /** Shown under the line: what it counts and what it can't know. */
  hint?: string;
}

export const TAX_LINES: Record<TaxLine, TaxLineInfo> = {
  wages: {
    label: "Pay deposited",
    section: "income",
    form: "W-2",
    hint: "Net pay that reached your accounts. Taxable wages are on your W-2; Paystubs shows gross pay and withholding.",
  },
  interest: { label: "Interest", section: "income", form: "1099-INT" },
  dividends: { label: "Dividends", section: "income", form: "1099-DIV" },
  capital_gain_distributions: { label: "Capital gain distributions", section: "income", form: "1099-DIV box 2a" },
  business_income: { label: "Business income", section: "income", form: "Schedule C" },
  rental_income: { label: "Rental income", section: "income", form: "Schedule E" },
  other_income: { label: "Other income", section: "income", form: "Schedule 1" },
  estimated_federal: { label: "Federal estimated payments", section: "paid", form: "1040-ES" },
  estimated_state: { label: "State & local tax payments", section: "paid", form: "State return" },
  charity: {
    label: "Charitable donations",
    section: "deductions",
    form: "Schedule A",
    hint: "Only gifts to qualified charities count; keep the receipts.",
  },
  medical: {
    label: "Medical & dental",
    section: "deductions",
    form: "Schedule A",
    hint: "Deductible only above 7.5% of income, and not what insurance or an HSA paid.",
  },
  mortgage: {
    label: "Mortgage & home equity payments",
    section: "deductions",
    form: "Form 1098",
    hint: "Payments include principal and escrow: only the interest is deductible, and Form 1098 from the lender has it.",
  },
  property_tax: { label: "Property taxes", section: "deductions", form: "Schedule A" },
  childcare: { label: "Childcare", section: "deductions", form: "Form 2441" },
  education: { label: "Education", section: "deductions", form: "1098-T / 1098-E" },
  hsa: { label: "HSA contributions (not through payroll)", section: "deductions", form: "Form 8889" },
  ira: { label: "IRA contributions", section: "deductions", form: "Schedule 1" },
  business_expense: { label: "Business expenses", section: "deductions", form: "Schedule C" },
  rental_expense: { label: "Rental expenses", section: "deductions", form: "Schedule E" },
};

export const TAX_LINE_IDS = Object.keys(TAX_LINES) as TaxLine[];

export const TAX_SECTIONS: { id: TaxSection; label: string }[] = [
  { id: "income", label: "Income" },
  { id: "paid", label: "Taxes paid" },
  { id: "deductions", label: "Deductions & credits" },
];

export function isTaxLine(v: unknown): v is TaxLine {
  return typeof v === "string" && Object.hasOwn(TAX_LINES, v);
}

function isIncomeLine(line: TaxLine | null): boolean {
  return line !== null && TAX_LINES[line].section === "income";
}

/* ------------------------------------------------------------------------------------------------ */
/* Tags                                                                                             */
/* ------------------------------------------------------------------------------------------------ */

const TAG_PREFIX = "tax:";
export const NOT_TAX_TAG = "tax:none";

export function taxTag(line: TaxLine): string {
  return `${TAG_PREFIX}${line}`;
}

/** A transaction's own tax line from its tags: a line, "none" (kept out), or undefined (no tag). */
export function taxLineFromTags(tags: readonly string[]): TaxLine | "none" | undefined {
  for (const t of tags) {
    const tag = t.trim().toLowerCase();
    if (!tag.startsWith(TAG_PREFIX)) continue;
    const v = tag.slice(TAG_PREFIX.length);
    if (v === "none") return "none";
    if (isTaxLine(v)) return v;
  }
  return undefined;
}

/** Tags with any tax tag replaced by `line` ("none" = kept out, null = back to the category's line). */
export function withTaxTag(tags: readonly string[], line: TaxLine | "none" | null): string[] {
  const rest = tags.filter((t) => !t.trim().toLowerCase().startsWith(TAG_PREFIX));
  return line ? [...rest, line === "none" ? NOT_TAX_TAG : taxTag(line)] : rest;
}

/* ------------------------------------------------------------------------------------------------ */
/* Investment income                                                                                */
/* ------------------------------------------------------------------------------------------------ */

/** Accounts whose income is taxed when earned (retirement accounts aren't). */
export const TAXABLE_INCOME_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>([
  "checking",
  "savings",
  "cash",
  "investment",
  "other_asset",
]);

/** Accounts a category may place taxes paid and deductions from: the taxable ones and credit cards. */
export const PAYMENT_CLASSES: ReadonlySet<AccountClass> = new Set<AccountClass>([...TAXABLE_INCOME_CLASSES, "credit_card"]);

/**
 * The tax line of an investment feed's income row from its type (`investment:dividend`,
 * `snaptrade:INTEREST`, …); null for anything else, reinvestments (the buy side) included.
 */
export function investmentIncomeLine(providerCategory: string | null, amountCents: Cents): TaxLine | null {
  const type = /^(investment|snaptrade):(.+)$/i.exec(providerCategory ?? "")?.[2]?.toLowerCase();
  if (!type || amountCents <= 0) return null;
  if (/^rei|reinvestof|buy|purchase/.test(type)) return null;
  if (/cap.?gain|capital/.test(type)) return "capital_gain_distributions";
  if (/interest/.test(type)) return "interest";
  if (/div|distribution/.test(type)) return "dividends";
  return null;
}

/* ------------------------------------------------------------------------------------------------ */
/* A year                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

/** A line item: an un-split transaction, or one line of a split (with its parent's tags). */
export interface TaxRow {
  transactionId: string;
  date: ISODate;
  accountId: string;
  accountClass: AccountClass;
  amountCents: Cents;
  payee: string;
  categoryId: string | null;
  tags: readonly string[];
  isTransfer: boolean;
  isExcluded: boolean;
  providerCategory: string | null;
  /** True for one line of a split transaction. */
  isSplitLine?: boolean;
}

export type TaxVia = "tag" | "investment" | "category";

export interface TaxPlacement {
  line: TaxLine;
  via: TaxVia;
}

/** Where a row lands (see the module comment); null when it isn't on any line. */
export function placeTaxRow(row: TaxRow, categoryLine: (categoryId: string) => TaxLine | null): TaxPlacement | null {
  if (row.isExcluded) return null;
  const tagged = taxLineFromTags(row.tags);
  if (tagged === "none") return null;
  if (tagged) return { line: tagged, via: "tag" };
  if (row.isTransfer) return null;
  const taxable = TAXABLE_INCOME_CLASSES.has(row.accountClass);
  const inv = taxable && !row.isSplitLine ? investmentIncomeLine(row.providerCategory, row.amountCents) : null;
  if (inv) return { line: inv, via: "investment" };
  const fromCategory = row.categoryId ? categoryLine(row.categoryId) : null;
  if (!fromCategory) return null;
  const from = TAX_LINES[fromCategory].section === "income" ? TAXABLE_INCOME_CLASSES : PAYMENT_CLASSES;
  return from.has(row.accountClass) ? { line: refineIncomeLine(fromCategory, row.payee), via: "category" } : null;
}

/**
 * Interest and dividends often share one category ("Interest & Dividends"): a row on either line
 * goes to the one its payee names, else stays where the category put it.
 */
export function refineIncomeLine(line: TaxLine, payee: string): TaxLine {
  if (line !== "interest" && line !== "dividends") return line;
  if (/dividend|\bdivs?\b/i.test(payee)) return "dividends";
  if (/interest|\bint\b/i.test(payee)) return "interest";
  return line;
}

/** The amount a row adds to its line: income as received, payments and deductions as paid (refunds lower them). */
export function lineAmount(line: TaxLine, amountCents: Cents): Cents {
  return TAX_LINES[line].section === "income" ? amountCents : -amountCents;
}

export interface PlacedRow extends TaxRow, TaxPlacement {
  /** What it adds to its line. */
  cents: Cents;
}

export interface TaxLineTotal {
  line: TaxLine;
  cents: Cents;
  rows: PlacedRow[];
}

export interface TaxYearSummary {
  lines: TaxLineTotal[];
  /** Income the feed reported twice (a dividend and its reinvestment, same day, same amount): counted once. */
  duplicates: number;
  /** Rows a category or feed type would have placed, left out because they're in a retirement account. */
  retirementRows: number;
}

/**
 * Every row placed on its line. A second investment income row in the same account with the same day
 * and amount is the feed reporting one payment twice and is counted once.
 */
export function summarizeTaxYear(rows: readonly TaxRow[], categoryLine: (categoryId: string) => TaxLine | null): TaxYearSummary {
  const byLine = new Map<TaxLine, PlacedRow[]>();
  const seenIncome = new Set<string>();
  let duplicates = 0;
  let retirementRows = 0;
  for (const row of rows) {
    const placed = placeTaxRow(row, categoryLine);
    if (!placed) {
      if (
        !row.isExcluded &&
        !row.isTransfer &&
        row.accountClass === "retirement" &&
        taxLineFromTags(row.tags) === undefined &&
        (investmentIncomeLine(row.providerCategory, row.amountCents) || isIncomeLine(row.categoryId ? categoryLine(row.categoryId) : null))
      ) {
        retirementRows++;
      }
      continue;
    }
    if (placed.via === "investment") {
      const key = `${row.accountId}|${row.date}|${row.amountCents}`;
      if (seenIncome.has(key)) {
        duplicates++;
        continue;
      }
      seenIncome.add(key);
    }
    const list = byLine.get(placed.line) ?? [];
    list.push({ ...row, ...placed, cents: lineAmount(placed.line, row.amountCents) });
    byLine.set(placed.line, list);
  }
  const lines = TAX_LINE_IDS.filter((l) => byLine.has(l)).map((line) => {
    const list = byLine.get(line)!.sort((a, b) => a.date.localeCompare(b.date) || a.payee.localeCompare(b.payee));
    return { line, cents: sumCents(list.map((r) => r.cents)), rows: list };
  });
  return { lines, duplicates, retirementRows };
}

export function sectionTotal(summary: TaxYearSummary, section: TaxSection): Cents {
  return sumCents(summary.lines.filter((l) => TAX_LINES[l.line].section === section).map((l) => l.cents));
}

/* ------------------------------------------------------------------------------------------------ */
/* Years and suggestions                                                                            */
/* ------------------------------------------------------------------------------------------------ */

/** The tax year shown by default: last year until the end of April (filing season), else this one. */
export function defaultTaxYear(today: ISODate): number {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) <= "04" ? year - 1 : year;
}

/** `?year=` as a tax year: a whole year from 1990 up to this one, else the default. */
export function parseTaxYear(raw: string | null | undefined, today: ISODate): number {
  const n = raw && /^\d{4}$/.test(raw) ? Number(raw) : NaN;
  return n >= 1990 && n <= Number(today.slice(0, 4)) ? n : defaultTaxYear(today);
}

/**
 * A tax line a category's name suggests (shown for a person to accept, never set on its own); null
 * when the name is ambiguous ("Mortgage & Rent", "Childcare & Education") or says nothing.
 */
export function suggestTaxLine(name: string, groupKind: string): TaxLine | null {
  const n = name.toLowerCase();
  const has = (re: RegExp) => re.test(n);
  if (groupKind === "income") {
    if (has(/pay ?check|salary|wage|payroll/)) return "wages";
    // "Interest & Dividends" → interest: dividends in investment accounts are found by their feed type
    // first, so what the category still catches is mostly bank interest.
    if (has(/interest/)) return "interest";
    if (has(/dividend/)) return "dividends";
    if (has(/rental|rent income/)) return "rental_income";
    if (has(/business|freelance|self.?employ|consult/)) return "business_income";
    return null;
  }
  if (has(/donation|charit|tithe|church/)) return "charity";
  if (has(/medical|doctor|dental|pharmac|prescription|health/) && !has(/insurance|club|gym/)) return "medical";
  if (has(/property tax/)) return "property_tax";
  if (has(/childcare|child care|daycare|day care/) && !has(/educat|tuition|school/)) return "childcare";
  if (has(/tuition|education|student loan/) && !has(/child/)) return "education";
  if (has(/mortgage|heloc|home equity/) && !has(/rent/)) return "mortgage";
  if (has(/\bira\b/)) return "ira";
  if (has(/\bhsa\b/)) return "hsa";
  if (has(/estimated tax|irs/)) return "estimated_federal";
  return null;
}
