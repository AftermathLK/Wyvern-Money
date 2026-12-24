import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filtersActive, flowTotals, inCashFlowView, isStatusFilter, matchesFilters, NO_FILTERS, type Row } from "./rows";

function row(over: Partial<Row>): Row {
  return {
    id: "t",
    date: "2026-03-05",
    accountId: "a1",
    amountCents: -1000,
    currency: "USD",
    payee: "Corner Cafe",
    rawDescription: "CORNER CAFE 123",
    categoryId: null,
    notes: null,
    tags: [],
    status: "posted",
    isTransfer: false,
    transferUserSet: false,
    isExcluded: false,
    needsReview: false,
    isSplit: false,
    householdSplit: null,
    categorizedBy: "none",
    isManual: false,
    isEmailAlert: false,
    hasTransferPair: false,
    transferPartner: null,
    splits: [],
    receipts: [],
    refund: null,
    lockedThrough: null,
    version: 1,
    accountName: "Checking",
    editable: true,
    ...over,
  };
}

const labels = { food: "Food · Dining", home: "Home · Supplies" };

describe("matchesFilters", () => {
  it("passes everything with no filters", () => {
    assert.equal(matchesFilters(row({}), NO_FILTERS, labels), true);
    assert.equal(filtersActive(NO_FILTERS), false);
  });

  it("finds text in the payee, bank text, notes, tags and category name", () => {
    const r = row({ notes: "birthday", tags: ["gift"], categoryId: "food" });
    for (const text of ["corner", "123", "BIRTH", "gift", "dining"]) {
      assert.equal(matchesFilters(r, { ...NO_FILTERS, text }, labels), true, text);
    }
    assert.equal(matchesFilters(r, { ...NO_FILTERS, text: "grocer" }, labels), false);
  });

  it("filters by direction and account", () => {
    assert.equal(matchesFilters(row({ amountCents: 500 }), { ...NO_FILTERS, direction: "out" }, labels), false);
    assert.equal(matchesFilters(row({ amountCents: 500 }), { ...NO_FILTERS, direction: "in" }, labels), true);
    assert.equal(matchesFilters(row({}), { ...NO_FILTERS, accountIds: ["a2"] }, labels), false);
  });

  it("matches a split row by any part's category", () => {
    const r = row({
      isSplit: true,
      splits: [
        { id: "s1", categoryId: "food", amountCents: -600, memo: null },
        { id: "s2", categoryId: "home", amountCents: -400, memo: null },
      ],
    });
    assert.equal(matchesFilters(r, { ...NO_FILTERS, categoryId: "home" }, labels), true);
    assert.equal(matchesFilters(r, { ...NO_FILTERS, categoryId: null }, labels), false);
  });

  it("counts a row as uncategorized only when it isn't split or a transfer", () => {
    const f = { ...NO_FILTERS, status: "uncategorized" as const };
    assert.equal(matchesFilters(row({}), f, labels), true);
    assert.equal(matchesFilters(row({ isTransfer: true }), f, labels), false);
    assert.equal(matchesFilters(row({ isSplit: true }), f, labels), false);
  });
});

describe("flowTotals", () => {
  it("leaves transfers and excluded rows out", () => {
    // In: 2,500 + 100 = 2,600. Out: -1,000 - 45 = -1,045. Net 1,555.
    const rows = [
      row({ amountCents: 2500 }),
      row({ amountCents: 100 }),
      row({ amountCents: -1000 }),
      row({ amountCents: -45 }),
      row({ amountCents: -9999, isTransfer: true }),
      row({ amountCents: 7777, isExcluded: true }),
    ];
    assert.deepEqual(flowTotals(rows, "USD"), { inflow: 2600, outflow: -1045, net: 1555, currency: "USD", leftOut: 0 });
  });

  it("never adds two currencies up: the household's rows count, the others are only counted", () => {
    const euro = [row({ amountCents: -300, currency: "EUR" }), row({ amountCents: 50, currency: "EUR" }), row({ amountCents: -1, currency: "EUR", isTransfer: true })];
    assert.deepEqual(flowTotals([row({ amountCents: -1000 }), ...euro], "USD"), { inflow: 0, outflow: -1000, net: -1000, currency: "USD", leftOut: 2 });
    // Only euro rows on the page: their own totals.
    assert.deepEqual(flowTotals(euro, "USD"), { inflow: 50, outflow: -300, net: -250, currency: "EUR", leftOut: 0 });
    assert.deepEqual(flowTotals([], "CAD"), { inflow: 0, outflow: 0, net: 0, currency: "CAD", leftOut: 0 });
  });
});

describe("isStatusFilter", () => {
  it("accepts only the listed filters", () => {
    assert.equal(isStatusFilter("review"), true);
    assert.equal(isStatusFilter("toString"), false);
    assert.equal(isStatusFilter(undefined), false);
  });
});

describe("inCashFlowView", () => {
  const outside = new Set(["brokerage"]);
  it("hides rows of accounts left out of cash flow until asked for", () => {
    assert.equal(inCashFlowView({ accountId: "checking" }, outside, false, []), true);
    assert.equal(inCashFlowView({ accountId: "brokerage" }, outside, false, []), false);
    assert.equal(inCashFlowView({ accountId: "brokerage" }, outside, true, []), true);
  });
  it("shows them when their account is picked in the filter", () => {
    assert.equal(inCashFlowView({ accountId: "brokerage" }, outside, false, ["brokerage"]), true);
    assert.equal(inCashFlowView({ accountId: "brokerage" }, outside, false, ["checking"]), false);
  });
});
