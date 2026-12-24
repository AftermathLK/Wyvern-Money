import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cashFlowAccounts, cashFlowDefault, countsInCashFlow, countsInNetWorth, storedCashFlowChoice } from "./cash-flow";

describe("cash flow accounts", () => {
  test("investment and retirement accounts are left out unless turned in; every other class counts", () => {
    assert.equal(cashFlowDefault("investment"), false);
    assert.equal(cashFlowDefault("retirement"), false);
    for (const c of ["checking", "savings", "cash", "credit_card", "loan", "real_estate", "vehicle", "other_asset", "other_liability"] as const) {
      assert.equal(cashFlowDefault(c), true, c);
    }
  });

  test("the owner's choice wins over the class", () => {
    assert.equal(countsInCashFlow({ accountClass: "retirement", countInCashFlow: null, foreign: false }), false);
    assert.equal(countsInCashFlow({ accountClass: "retirement", countInCashFlow: true, foreign: false }), true);
    assert.equal(countsInCashFlow({ accountClass: "checking", countInCashFlow: null, foreign: false }), true);
    assert.equal(countsInCashFlow({ accountClass: "checking", countInCashFlow: false, foreign: false }), false);
  });

  test("another currency than the household's never counts, whatever was chosen", () => {
    assert.equal(countsInCashFlow({ accountClass: "checking", countInCashFlow: null, foreign: true }), false);
    assert.equal(countsInCashFlow({ accountClass: "checking", countInCashFlow: true, foreign: true }), false);
    assert.equal(countsInNetWorth({ includeInNetWorth: true, foreign: true }), false);
    assert.equal(countsInNetWorth({ includeInNetWorth: true, foreign: false }), true);
    assert.equal(countsInNetWorth({ includeInNetWorth: false, foreign: false }), false);
  });

  test("a list keeps only the accounts that count, in order", () => {
    const list = [
      { id: "a", accountClass: "checking" as const, countInCashFlow: null, foreign: false },
      { id: "b", accountClass: "investment" as const, countInCashFlow: null, foreign: false },
      { id: "c", accountClass: "investment" as const, countInCashFlow: true, foreign: false },
      { id: "d", accountClass: "savings" as const, countInCashFlow: false, foreign: false },
    ];
    assert.deepEqual(
      cashFlowAccounts(list).map((a) => a.id),
      ["a", "c"],
    );
  });

  test("a choice that is the class's default is stored as none, so a class change carries the default", () => {
    assert.equal(storedCashFlowChoice("investment", false), null);
    assert.equal(storedCashFlowChoice("investment", true), true);
    assert.equal(storedCashFlowChoice("checking", true), null);
    assert.equal(storedCashFlowChoice("checking", false), false);
  });
});
