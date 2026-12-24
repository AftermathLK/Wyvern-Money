import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  allocateCents,
  applyBps,
  centsToDecimalString,
  currencyCode,
  decimalToCents,
  divideCents,
  formatBps,
  formatCents,
  MoneyError,
  multiplyDecimal6,
  parseCsvAmountToCents,
  parseMoneyToCents,
  percentBps,
  quantityTimesPriceToCents,
  sharesAreValid,
  sumCents,
  toDecimal6,
  unitPriceFromValue,
} from "@/lib/money";

describe("parsing", () => {
  test("parseMoneyToCents accepts what people type", () => {
    assert.equal(parseMoneyToCents("$1,234.56"), 123456);
    assert.equal(parseMoneyToCents("-12"), -1200);
    assert.equal(parseMoneyToCents("+5"), 500);
    assert.equal(parseMoneyToCents("(45.00)"), -4500);
  });

  test("a decimal comma is one where it can't be anything else, and what could be two amounts is neither", () => {
    for (const [text, cents] of [["12,5", 1250], ["1250,50", 125050], ["2.345,67", 234567], ["1 234,56", 123456], ["1'234'567,89", 123456789], ["-0,5", -50], [",75", 75], ["€12,50", 1250], ["12,50 €", 1250], ["(3,20)", -320], ["1,234", 123400], ["1,234,567.8", 123456780]] as const) {
      assert.equal(parseMoneyToCents(text), cents, text);
    }
    for (const bad of ["2.345", "12.345", "1.200", "$1.2345", "1234,567", "1.23,45", "1,2,3", "1.234.56,7", "12,", "1.234'567,89"]) assert.equal(parseMoneyToCents(bad), null, bad);
  });

  test("amounts under a dollar without a leading zero (some banks print .25 and -.10)", () => {
    assert.equal(parseMoneyToCents(".25"), 25);
    assert.equal(parseMoneyToCents("-.10"), -10);
    assert.equal(parseCsvAmountToCents("-.66"), -66);
  });

  test("parseMoneyToCents rejects non-amounts", () => {
    for (const bad of ["", " ", ".", "abc", "1.2.3", "12a", "--5"]) assert.equal(parseMoneyToCents(bad), null, JSON.stringify(bad));
  });

  test("parseCsvAmountToCents handles bank-export notations", () => {
    assert.equal(parseCsvAmountToCents("12.34-"), -1234, "trailing minus");
    assert.equal(parseCsvAmountToCents("12.34 DR"), -1234, "DR = money out");
    assert.equal(parseCsvAmountToCents("12.34 CR"), 1234, "CR = money in");
    assert.equal(parseCsvAmountToCents("(12.34)"), -1234, "parentheses");
    assert.equal(parseCsvAmountToCents("1.234,56", { decimalComma: true }), 123456, "decimal comma");
    assert.equal(parseCsvAmountToCents("-1 234,56", { decimalComma: true }), -123456, "space grouping");
    assert.equal(parseCsvAmountToCents("1'234.50"), 123450, "apostrophe grouping");
    assert.equal(parseCsvAmountToCents("n/a"), null);
  });
  test("invalid grouping is not silently scaled", () => {
    assert.equal(parseCsvAmountToCents("12,34"), null, "a file says itself how it writes decimals");
    assert.equal(parseCsvAmountToCents("1 234,56"), null);
    assert.equal(parseCsvAmountToCents("12.345"), 1235, "rounds half away from zero");
    assert.equal(parseCsvAmountToCents("12.34", { decimalComma: true }), null);
    assert.equal(parseCsvAmountToCents("12,34", { decimalComma: true }), 1234);
  });

  test("redundant debit notation keeps the debit sign", () => {
    for (const text of ["-12.34 DR", "(12.34) DR", "12.34- DR", "(-12.34)"]) {
      assert.equal(parseCsvAmountToCents(text), -1234);
    }
    assert.equal(parseCsvAmountToCents("-12.34 CR"), null);
  });

  test("rounding helpers reject unsafe results", () => {
    assert.throws(() => applyBps(Number.MAX_SAFE_INTEGER, 10001), MoneyError);
    assert.throws(() => divideCents(Number.MAX_SAFE_INTEGER, 1, 100), MoneyError);
  });

  test("decimalToCents converts provider decimals exactly", () => {
    assert.equal(decimalToCents(1.005), 101, "1.005 as written, not as a float");
    assert.equal(decimalToCents("-0.5"), -50);
    assert.equal(decimalToCents("0.004"), 0);
    assert.throws(() => decimalToCents("abc"), MoneyError);
    assert.throws(() => decimalToCents(Number.NaN), MoneyError);
  });
});

describe("formatting", () => {
  test("centsToDecimalString", () => {
    assert.equal(centsToDecimalString(123456), "1234.56");
    assert.equal(centsToDecimalString(-5), "-0.05");
    assert.equal(centsToDecimalString(0), "0.00");
  });

  test("formatCents", () => {
    assert.equal(formatCents(123456), "$1,234.56");
    assert.equal(formatCents(-5), "-$0.05");
    assert.equal(formatCents(500, { signDisplay: "always" }), "+$5.00");
    assert.equal(formatCents(123456, { hideCents: true }), "$1,235");
    assert.throws(() => formatCents(1.5), MoneyError, "never formats fractional cents");
  });

  test("formatBps", () => {
    assert.equal(formatBps(1234), "12.3%");
    assert.equal(formatBps(-50, { digits: 2 }), "-0.50%");
    assert.equal(formatBps(100, { signDisplay: "always" }), "+1.0%");
  });
});

describe("arithmetic", () => {
  test("sumCents is exact and refuses non-integers", () => {
    assert.equal(sumCents([1, 2, 3]), 6);
    assert.equal(sumCents([]), 0);
    assert.equal(sumCents([Number.MAX_SAFE_INTEGER - 1, 1]), Number.MAX_SAFE_INTEGER);
    assert.throws(() => sumCents([0.5]), MoneyError);
    assert.throws(() => sumCents([Number.MAX_SAFE_INTEGER, 1]), MoneyError, "overflow is an error, not a rounded number");
  });

  test("divideCents rounds half away from zero", () => {
    assert.equal(divideCents(1000, 3), 333);
    assert.equal(divideCents(-1000, 3), -333);
    assert.equal(divideCents(1050, 1, 100), 1100, "to whole dollars");
    assert.equal(divideCents(-1050, 1, 100), -1100);
    assert.throws(() => divideCents(1000, 0), MoneyError);
  });

  test("percentBps and applyBps", () => {
    assert.equal(percentBps(1, 3), 3333);
    assert.equal(percentBps(2, 3), 6667);
    assert.equal(percentBps(5, 0), 0);
    assert.equal(applyBps(10000, 2500), 2500);
    assert.equal(applyBps(-1, 5000), -1, "half away from zero");
    assert.throws(() => applyBps(100, 1.5), MoneyError);
  });

  test("allocateCents never loses or invents a cent", () => {
    assert.deepEqual(allocateCents(100, [1, 1, 1]), [34, 33, 33]);
    assert.deepEqual(allocateCents(-100, [1, 1, 1]), [-34, -33, -33]);
    assert.deepEqual(allocateCents(0, [1, 2]), [0, 0]);
    assert.deepEqual(allocateCents(7, []), []);
    assert.throws(() => allocateCents(5, [0, 0]), MoneyError);
    // Property check over many random splits: exact total, each share within a cent of its exact value.
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let run = 0; run < 500; run++) {
      const total = rand(2_000_000) - 1_000_000;
      const weights = Array.from({ length: 1 + rand(6) }, () => rand(10));
      if (!weights.some((w) => w > 0)) weights[0] = 1;
      const parts = allocateCents(total, weights);
      const sumW = weights.reduce((a, b) => a + b, 0);
      assert.equal(sumCents(parts), total);
      parts.forEach((p, i) => assert.ok(Math.abs(p - (total * weights[i]) / sumW) < 1, `share ${i} of ${total} by ${weights}`));
    }
  });
});

describe("quantities and prices (numeric(18,6) strings)", () => {
  test("quantityTimesPriceToCents multiplies exactly, rounds once", () => {
    assert.equal(quantityTimesPriceToCents("1.5", "10.005"), 1501, "1500.75 cents rounds up");
    assert.equal(quantityTimesPriceToCents("0.000001", "65000"), 7, "a sliver of a coin");
    assert.equal(quantityTimesPriceToCents("-2", "3.33"), -666);
  });

  test("unitPriceFromValue", () => {
    assert.equal(unitPriceFromValue(150075, "1.5"), "1000.500000");
    assert.equal(unitPriceFromValue(100, "0"), "0.000000");
    assert.equal(unitPriceFromValue(1, "3"), "0.003333");
  });

  test("toDecimal6 and multiplyDecimal6", () => {
    assert.equal(toDecimal6("1.5"), "1.500000");
    assert.equal(toDecimal6("-0.0000005"), "-0.000001");
    assert.equal(toDecimal6(2), "2.000000");
    assert.equal(multiplyDecimal6("1.25", "100"), "125.000000");
  });
});

describe("misc", () => {
  test("currencyCode keeps 3-letter codes only", () => {
    assert.equal(currencyCode("usd"), "USD");
    assert.equal(currencyCode(" eur "), "EUR");
    assert.equal(currencyCode("SHIB"), "USD", "a crypto unit is not a currency");
    assert.equal(currencyCode(null), "USD");
    assert.equal(currencyCode("x", "CAD"), "CAD");
  });

  test("sharesAreValid needs integers summing to 100%", () => {
    assert.equal(sharesAreValid({ a: 5000, b: 5000 }), true);
    assert.equal(sharesAreValid({ a: 5000 }), false);
    assert.equal(sharesAreValid({}), false);
    assert.equal(sharesAreValid({ a: 10000.5 }), false);
    assert.equal(sharesAreValid({ a: 12000, b: -2000 }), false);
  });
});
