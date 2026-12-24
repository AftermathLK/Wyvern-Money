import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expenseFromYahoo,
  expenseInputText,
  formatAverageExpense,
  formatExpense,
  fundCosts,
  isFund,
  parseExpense,
  yearlyCostCents,
  type FeeHolding,
} from "./fund-fees";

const pos = (holdingId: string, valueCents: number, typedPpm: number | null = null, editable = true) => ({ holdingId, valueCents, typedPpm, editable });
const fund = (key: string, fetchedPpm: number | null, positions: FeeHolding["positions"], isAFund = true): FeeHolding => ({
  key,
  ticker: key.startsWith("key:") ? null : key,
  name: key,
  fund: isAFund,
  fetchedPpm,
  positions,
});

describe("yearlyCostCents", () => {
  it("is the value times the cost, to the cent", () => {
    assert.equal(yearlyCostCents(10_000_000, 300), 3_000); // $100,000 at 0.03% = $30.00
    assert.equal(yearlyCostCents(1_234_567, 150), 185); // $12,345.67 at 0.015% = $1.85185 → $1.85
    assert.equal(yearlyCostCents(100, 5_000), 1); // half a cent rounds up
    assert.equal(yearlyCostCents(99, 5_000), 0); // 0.495 of a cent
  });
  it("costs nothing on a value at or below zero, or at no cost", () => {
    assert.equal(yearlyCostCents(0, 300), 0);
    assert.equal(yearlyCostCents(-5_000_000, 300), 0);
    assert.equal(yearlyCostCents(5_000_000, 0), 0);
  });
  it("stays exact past what a float holds", () => {
    // $90 billion at 9.9999%: 9e12 × 99,999 = 8.99991e17 > 2^53
    assert.equal(yearlyCostCents(9_000_000_000_000, 99_999), 899_991_000_000);
  });
});

describe("fundCosts", () => {
  // VTI from Yahoo; a 401(k) trust with no ticker, typed in one account and not the other; FXAIX typed over Yahoo's;
  // a stock and cash.
  const holdings: FeeHolding[] = [
    fund("VTI", 300, [pos("a", 6_000_000)]),
    fund("key:trust", null, [pos("b1", 3_000_000, 750), pos("b2", 1_000_000, null, false)]),
    fund("FXAIX", 150, [pos("c", 2_000_000, 200)]),
    fund("AAPL", null, [pos("d", 1_500_000)], false),
    fund("VMFXX", null, [pos("e", 500_000)], false),
  ];
  const s = fundCosts(holdings, 600);

  it("adds up the funds, worked by hand", () => {
    assert.equal(s.fundValueCents, 12_000_000); // 60,000 + 40,000 + 20,000
    assert.equal(s.knownFundValueCents, 11_000_000);
    assert.equal(s.unknownFundValueCents, 1_000_000);
    assert.equal(s.unknownCount, 1);
    assert.equal(s.otherValueCents, 2_000_000);
    assert.equal(s.otherCount, 2);
    assert.equal(s.yearlyCents, 4_450); // $18.00 + $22.50 + $4.00
    // (6,000,000 × 300 + 3,000,000 × 750 + 2,000,000 × 200) ÷ 11,000,000 = 404.5 → 405; ÷ 13,000,000 = 342.3 → 342
    assert.equal(s.averageFundPpm, 405);
    assert.equal(s.portfolioPpm, 342);
    assert.equal(s.baseCents, 13_000_000);
  });

  it("lists the funds costliest first, each with its source", () => {
    assert.deepEqual(
      s.rows.map((r) => [r.key, r.yearlyCents, r.ppm, r.source, r.unknownCount, r.editableIds.join(), r.typedEditable]),
      [
        ["key:trust", 2_250, 750, "typed", 1, "b1", true],
        ["VTI", 1_800, 300, "yahoo", 0, "a", false],
        ["FXAIX", 400, 200, "typed", 0, "c", true],
      ],
    );
  });

  it("works the drag out on the known part, checked with exact decimals", () => {
    // $130,000 losing $44.50 a year of it (0.0342%), growing 6%
    assert.deepEqual(
      s.drag.map((d) => [d.years, d.withoutCents, d.withCents, d.takesCents, d.takesBps]),
      [
        [10, 23_281_020, 23_201_450, 79_570, 34],
        [20, 41_692_761, 41_408_252, 284_509, 68],
        [30, 74_665_385, 73_902_423, 762_962, 102],
      ],
    );
  });

  it("takes a 1% fund's hand-worked share over 10, 20 and 30 years", () => {
    // $100,000 at 6%: 1.06^30 = 5.7434912; with 1% off each year (1.06 × 0.99)^30 = 4.2484626
    const one = fundCosts([fund("X", 10_000, [pos("x", 10_000_000)])], 600);
    assert.equal(one.yearlyCents, 100_000);
    assert.deepEqual(
      one.drag.map((d) => [d.years, d.withoutCents, d.withCents, d.takesCents, d.takesBps]),
      [
        [10, 17_908_477, 16_196_106, 1_712_371, 956],
        [20, 32_071_355, 26_231_384, 5_839_971, 1_821],
        [30, 57_434_912, 42_484_626, 14_950_286, 2_603],
      ],
    );
    // The share is the same at any growth: 1 − 0.99^30
    assert.deepEqual(fundCosts([fund("X", 10_000, [pos("x", 10_000_000)])], 0).drag.map((d) => d.takesBps), [956, 1_821, 2_603]);
  });

  it("takes nothing without costs, and has no drag without a base", () => {
    const free = fundCosts([fund("FZROX", 0, [pos("z", 5_000_000)])], 600);
    assert.equal(free.yearlyCents, 0);
    assert.equal(free.averageFundPpm, 0);
    assert.ok(free.drag.every((d) => d.takesCents === 0 && d.takesBps === 0 && d.withoutCents === d.withCents));
    const unknown = fundCosts([fund("key:t", null, [pos("t", 5_000_000)])], 600);
    assert.equal(unknown.averageFundPpm, null);
    assert.equal(unknown.portfolioPpm, null);
    assert.deepEqual(unknown.drag, []);
    assert.equal(unknown.rows[0].source, "unknown");
    assert.deepEqual(fundCosts([], 600).drag, []);
  });

  it("weighs a fund's positions by value and says when Yahoo's and typed costs mix", () => {
    const s2 = fundCosts([fund("VOO", 300, [pos("p", 3_000_000), pos("q", 1_000_000, 1_000)])], 600);
    // (3,000,000 × 300 + 1,000,000 × 1,000) ÷ 4,000,000 = 475
    assert.equal(s2.rows[0].ppm, 475);
    assert.equal(s2.rows[0].source, "mixed");
    assert.equal(s2.rows[0].yearlyCents, 900 + 1_000);
  });

  it("puts funds of unknown cost after the rest, by value", () => {
    const s3 = fundCosts([fund("key:a", null, [pos("a", 100)]), fund("key:b", null, [pos("b", 900)]), fund("C", 0, [pos("c", 50)])], 600);
    assert.deepEqual(s3.rows.map((r) => r.key), ["C", "key:b", "key:a"]);
  });

  it("counts a typed cost even on a holding that isn't a fund", () => {
    const s4 = fundCosts([fund("X", null, [pos("x", 1_000_000, 500)], false)], 600);
    assert.equal(s4.rows.length, 1);
    assert.equal(s4.otherCount, 0);
    assert.equal(s4.yearlyCents, 500);
  });
});

describe("isFund", () => {
  it("goes by Yahoo's quote type, else the feed's type", () => {
    assert.equal(isFund("ETF", "equity"), true);
    assert.equal(isFund("MUTUALFUND", "other"), true);
    assert.equal(isFund("EQUITY", "etf"), false);
    assert.equal(isFund("MONEYMARKET", "cash"), false);
    assert.equal(isFund("CRYPTOCURRENCY", "crypto"), false);
    assert.equal(isFund(null, "mutual_fund"), true);
    assert.equal(isFund(undefined, "other"), true);
    assert.equal(isFund("", "equity"), false);
    assert.equal(isFund(null, "cash"), false);
    assert.equal(isFund(null, "fixed_income"), false);
  });
});

describe("expense text", () => {
  it("reads Yahoo's fractions, float noise and all", () => {
    assert.equal(expenseFromYahoo(0.00029999999), 300);
    assert.equal(expenseFromYahoo(0.00014999999), 150);
    assert.equal(expenseFromYahoo(0), 0);
    assert.equal(expenseFromYahoo(null, 0.0075), 7_500);
    assert.equal(expenseFromYahoo(0.0004, 0.0005), 400);
    assert.equal(expenseFromYahoo(undefined, "0.03", -0.001, 0.5, Number.NaN), null);
  });
  it("reads a typed percent", () => {
    assert.equal(parseExpense("0.03"), 300);
    assert.equal(parseExpense("0.03 %"), 300);
    assert.equal(parseExpense(".015"), 150);
    assert.equal(parseExpense("0.0075"), 75);
    assert.equal(parseExpense("1.25%"), 12_500);
    assert.equal(parseExpense("0"), 0);
    assert.equal(parseExpense("10"), 100_000);
    for (const bad of ["", "%", "10.01", "0.00001", "-0.1", "abc", "1.", "1,5"]) assert.equal(parseExpense(bad), null, bad);
  });
  it("writes a percent without trailing zeros", () => {
    assert.equal(formatExpense(300), "0.03%");
    assert.equal(formatExpense(150), "0.015%");
    assert.equal(formatExpense(75), "0.0075%");
    assert.equal(formatExpense(12_500), "1.25%");
    assert.equal(formatExpense(0), "0%");
    assert.equal(formatExpense(100_000), "10%");
    assert.equal(expenseInputText(150), "0.015");
    assert.equal(formatAverageExpense(405), "0.041%");
    assert.equal(formatAverageExpense(342), "0.034%");
  });
});
