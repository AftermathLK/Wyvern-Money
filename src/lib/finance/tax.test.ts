import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TaxLine } from "@/lib/db/schema";
import {
  defaultTaxYear,
  investmentIncomeLine,
  lineAmount,
  parseTaxYear,
  placeTaxRow,
  refineIncomeLine,
  sectionTotal,
  suggestTaxLine,
  summarizeTaxYear,
  taxLineFromTags,
  withTaxTag,
  type TaxRow,
} from "./tax";

// Synthetic rows: made-up payees and amounts.
const CATS: Record<string, TaxLine | null> = { pay: "wages", med: "medical", gifts: "charity", food: null, intdiv: "interest" };
const catLine = (id: string) => CATS[id] ?? null;

let n = 0;
const row = (over: Partial<TaxRow>): TaxRow => ({
  transactionId: `t${++n}`,
  date: "2026-03-15",
  accountId: "chk",
  accountClass: "checking",
  amountCents: -1000,
  payee: "Payee",
  categoryId: null,
  tags: [],
  isTransfer: false,
  isExcluded: false,
  providerCategory: null,
  ...over,
});

describe("tags", () => {
  test("a tax tag names a line, tax:none keeps a row out, others are ignored", () => {
    assert.equal(taxLineFromTags(["vacation", "tax:medical"]), "medical");
    assert.equal(taxLineFromTags(["TAX:Charity "]), "charity");
    assert.equal(taxLineFromTags(["tax:none"]), "none");
    assert.equal(taxLineFromTags(["tax:bogus", "reimbursable"]), undefined);
    assert.equal(taxLineFromTags([]), undefined);
  });

  test("setting a tax tag replaces any other and keeps the rest", () => {
    assert.deepEqual(withTaxTag(["trip", "tax:medical"], "charity"), ["trip", "tax:charity"]);
    assert.deepEqual(withTaxTag(["trip", "tax:medical"], "none"), ["trip", "tax:none"]);
    assert.deepEqual(withTaxTag(["trip", "tax:medical"], null), ["trip"]);
  });
});

describe("investment income", () => {
  test("feed types map to lines; reinvestments, buys and outflows don't count", () => {
    assert.equal(investmentIncomeLine("investment:dividend", 500), "dividends");
    assert.equal(investmentIncomeLine("investment:dividendreinvest", 500), "dividends");
    assert.equal(investmentIncomeLine("snaptrade:INTEREST", 120), "interest");
    assert.equal(investmentIncomeLine("investment:capital gain long", 900), "capital_gain_distributions");
    assert.equal(investmentIncomeLine("snaptrade:DISTRIBUTION", 50), "dividends");
    assert.equal(investmentIncomeLine("investment:reinvestofincome", -500), null);
    assert.equal(investmentIncomeLine("investment:rei", 500), null);
    assert.equal(investmentIncomeLine("investment:buy", 500), null);
    assert.equal(investmentIncomeLine("investment:dividend", -500), null);
    assert.equal(investmentIncomeLine("investment:fee", 500), null);
    assert.equal(investmentIncomeLine("Food and Drink", 500), null);
    assert.equal(investmentIncomeLine(null, 500), null);
  });
});

describe("placing a row", () => {
  test("a tag wins over the feed type and the category", () => {
    const r = row({ accountClass: "investment", providerCategory: "investment:dividend", amountCents: 500, categoryId: "intdiv", tags: ["tax:other_income"] });
    assert.deepEqual(placeTaxRow(r, catLine), { line: "other_income", via: "tag" });
  });

  test("the feed type wins over the category for investment income", () => {
    const r = row({ accountClass: "investment", providerCategory: "investment:dividend", amountCents: 500, categoryId: "intdiv" });
    assert.deepEqual(placeTaxRow(r, catLine), { line: "dividends", via: "investment" });
  });

  test("otherwise the category decides", () => {
    assert.deepEqual(placeTaxRow(row({ categoryId: "med" }), catLine), { line: "medical", via: "category" });
    assert.equal(placeTaxRow(row({ categoryId: "food" }), catLine), null);
    assert.equal(placeTaxRow(row({}), catLine), null);
  });

  test("transfers and retirement accounts count only when tagged; excluded rows never", () => {
    assert.equal(placeTaxRow(row({ categoryId: "med", isTransfer: true }), catLine), null);
    assert.deepEqual(placeTaxRow(row({ isTransfer: true, tags: ["tax:ira"] }), catLine), { line: "ira", via: "tag" });
    const ret = row({ accountClass: "retirement", providerCategory: "investment:dividend", amountCents: 500 });
    assert.equal(placeTaxRow(ret, catLine), null);
    assert.equal(placeTaxRow({ ...ret, tags: ["tax:dividends"] }, catLine)?.line, "dividends");
    assert.equal(placeTaxRow(row({ categoryId: "med", isExcluded: true, tags: ["tax:medical"] }), catLine), null);
    assert.equal(placeTaxRow(row({ categoryId: "med", tags: ["tax:none"] }), catLine), null);
  });

  test("a category counts money paid by card, but no income there, and nothing from a loan account", () => {
    assert.deepEqual(placeTaxRow(row({ accountClass: "credit_card", categoryId: "gifts" }), catLine), { line: "charity", via: "category" });
    assert.deepEqual(placeTaxRow(row({ accountClass: "credit_card", categoryId: "med", amountCents: 2500 }), catLine), {
      line: "medical",
      via: "category",
    });
    assert.equal(placeTaxRow(row({ accountClass: "credit_card", categoryId: "pay", amountCents: 5000 }), catLine), null);
    assert.equal(placeTaxRow(row({ accountClass: "loan", categoryId: "med", amountCents: 2500 }), catLine), null);
    assert.equal(placeTaxRow(row({ accountClass: "retirement", categoryId: "gifts" }), catLine), null);
    assert.deepEqual(placeTaxRow(row({ accountClass: "loan", tags: ["tax:mortgage"] }), catLine), { line: "mortgage", via: "tag" });
  });

  test("a combined interest and dividends category goes by the payee", () => {
    assert.deepEqual(placeTaxRow(row({ categoryId: "intdiv", amountCents: 900, payee: "Dividend Received VTI" }), catLine), {
      line: "dividends",
      via: "category",
    });
    assert.equal(placeTaxRow(row({ categoryId: "intdiv", amountCents: 90, payee: "Interest Payment" }), catLine)?.line, "interest");
    assert.equal(placeTaxRow(row({ categoryId: "intdiv", amountCents: 90, payee: "Bank credit" }), catLine)?.line, "interest");
    assert.equal(refineIncomeLine("dividends", "INT PAID"), "interest");
    assert.equal(refineIncomeLine("charity", "Dividend fund drive"), "charity");
  });

  test("a split line goes by its own category, never by the parent's feed type", () => {
    const r = row({ accountClass: "investment", providerCategory: "investment:dividend", amountCents: 500, categoryId: "gifts", isSplitLine: true });
    assert.deepEqual(placeTaxRow(r, catLine), { line: "charity", via: "category" });
  });
});

describe("a year", () => {
  test("income counts as received, deductions as paid; refunds lower a deduction", () => {
    assert.equal(lineAmount("wages", 250_000), 250_000);
    assert.equal(lineAmount("medical", -12_000), 12_000);
    assert.equal(lineAmount("medical", 3_000), -3_000);
  });

  test("totals per line, in line order, rows by date", () => {
    const s = summarizeTaxYear(
      [
        row({ date: "2026-05-01", categoryId: "med", amountCents: -20_000, payee: "Clinic" }),
        row({ date: "2026-02-01", categoryId: "med", amountCents: -5_000, payee: "Pharmacy" }),
        row({ date: "2026-06-01", categoryId: "med", amountCents: 2_500, payee: "Clinic refund" }),
        row({ date: "2026-01-15", categoryId: "pay", amountCents: 310_000, payee: "Employer" }),
        row({ date: "2026-01-20", categoryId: "food", amountCents: -4_000 }),
        row({ date: "2026-03-01", categoryId: "gifts", amountCents: -10_000, payee: "Food bank" }),
      ],
      catLine,
    );
    assert.deepEqual(
      s.lines.map((l) => [l.line, l.cents, l.rows.length]),
      [
        ["wages", 310_000, 1],
        ["charity", 10_000, 1],
        ["medical", 22_500, 3],
      ],
    );
    assert.deepEqual(
      s.lines[2].rows.map((r) => r.payee),
      ["Pharmacy", "Clinic", "Clinic refund"],
    );
    assert.equal(sectionTotal(s, "income"), 310_000);
    assert.equal(sectionTotal(s, "deductions"), 32_500);
    assert.equal(sectionTotal(s, "paid"), 0);
  });

  test("a dividend reported twice by the feed (dividend + its reinvestment) counts once", () => {
    const base = { accountId: "brk", accountClass: "investment" as const, date: "2026-03-31", amountCents: 4_321 };
    const s = summarizeTaxYear(
      [
        row({ ...base, providerCategory: "investment:dividend" }),
        row({ ...base, providerCategory: "investment:dividendreinvest" }),
        row({ ...base, providerCategory: "investment:reinvestofincome", amountCents: -4_321 }),
        // Same amount on another day, or in another account: a separate payment.
        row({ ...base, date: "2026-06-30", providerCategory: "investment:dividend" }),
        row({ ...base, accountId: "brk2", providerCategory: "investment:dividend" }),
      ],
      catLine,
    );
    assert.deepEqual(s.lines.map((l) => [l.line, l.cents, l.rows.length]), [["dividends", 12_963, 3]]);
    assert.equal(s.duplicates, 1);
  });

  test("retirement rows that would have counted are reported, not counted", () => {
    const s = summarizeTaxYear(
      [
        row({ accountClass: "retirement", providerCategory: "investment:dividend", amountCents: 900 }),
        row({ accountClass: "retirement", categoryId: "intdiv", amountCents: 100 }),
        row({ accountClass: "retirement", categoryId: "food", amountCents: -100 }),
        row({ accountClass: "retirement", categoryId: "gifts", amountCents: -100 }),
      ],
      catLine,
    );
    assert.equal(s.lines.length, 0);
    assert.equal(s.retirementRows, 2);
  });
});

describe("years and suggestions", () => {
  test("last year until the end of April, then this one", () => {
    assert.equal(defaultTaxYear("2027-01-02"), 2026);
    assert.equal(defaultTaxYear("2027-04-30"), 2026);
    assert.equal(defaultTaxYear("2027-05-01"), 2027);
    assert.equal(defaultTaxYear("2026-12-06"), 2026);
  });

  test("a year from the address: whole years up to this one, else the default", () => {
    assert.equal(parseTaxYear("2024", "2026-12-06"), 2024);
    assert.equal(parseTaxYear("2027", "2026-12-06"), 2026);
    assert.equal(parseTaxYear("1989", "2027-02-01"), 2026);
    assert.equal(parseTaxYear("20x5", "2027-02-01"), 2026);
    assert.equal(parseTaxYear(null, "2027-02-01"), 2026);
  });

  test("names suggest a line; ambiguous ones don't", () => {
    assert.equal(suggestTaxLine("Paychecks", "income"), "wages");
    assert.equal(suggestTaxLine("Interest & Dividends", "income"), "interest");
    assert.equal(suggestTaxLine("Other Income", "income"), null);
    assert.equal(suggestTaxLine("Gifts & Donations", "variable"), "charity");
    assert.equal(suggestTaxLine("Health & Medical", "variable"), "medical");
    assert.equal(suggestTaxLine("Health Insurance", "fixed"), null);
    assert.equal(suggestTaxLine("Mortgage & Rent", "fixed"), null);
    assert.equal(suggestTaxLine("Childcare & Education", "fixed"), null);
    assert.equal(suggestTaxLine("Daycare", "fixed"), "childcare");
    assert.equal(suggestTaxLine("Groceries", "variable"), null);
  });
});
