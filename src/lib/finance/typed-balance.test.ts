import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMoneyToCents } from "@/lib/money";
import { balanceToTyped, flipTypedSign, minusMeaning, sideChangeTurnsSign, typedToBalance } from "./typed-balance";

describe("typedToBalance", () => {
  it("keeps an asset's own sign", () => {
    assert.equal(typedToBalance(12000, "checking"), 12000);
    assert.equal(typedToBalance(-12000, "checking"), -12000);
    assert.equal(typedToBalance(-500, "investment"), -500);
    assert.equal(typedToBalance(42_500_000, "real_estate"), 42_500_000);
  });
  it("stores what is owed as negative, and a credit balance as positive", () => {
    for (const c of ["credit_card", "loan", "other_liability"] as const) {
      assert.equal(typedToBalance(50000, c), -50000);
      assert.equal(typedToBalance(-2500, c), 2500);
    }
  });
  it("never returns minus zero", () => {
    for (const c of ["checking", "credit_card"] as const) {
      for (const zero of [0, -0]) assert.ok(Object.is(typedToBalance(zero, c), 0), c);
    }
  });
  it("shows a stored balance the way it was typed", () => {
    for (const c of ["checking", "credit_card", "loan", "vehicle"] as const) {
      for (const cents of [-12000, 0, 12000]) assert.equal(typedToBalance(balanceToTyped(cents, c), c), cents);
    }
  });
});

describe("flipTypedSign", () => {
  it("adds or drops the minus and leaves the digits alone", () => {
    assert.equal(flipTypedSign("120"), "-120");
    assert.equal(flipTypedSign("-120"), "120");
    assert.equal(flipTypedSign("1,250.5"), "-1,250.5");
    assert.equal(flipTypedSign(".52"), "-.52");
    assert.equal(flipTypedSign(""), "-");
    assert.equal(flipTypedSign("-"), "");
  });
  it("turns the sign of every other accepted spelling", () => {
    for (const s of ["$120", "+120", "(120)", "$-120", "- 120", "-$120"]) {
      assert.equal(parseMoneyToCents(flipTypedSign(s)), 0 - parseMoneyToCents(s)!, s);
    }
  });
  it("leaves text it can't read as it is", () => {
    assert.equal(flipTypedSign("abc"), "abc");
  });
});

describe("minusMeaning", () => {
  it("says nothing without a minus", () => {
    for (const s of ["", "-", "0", "-0", "120", "abc"]) assert.equal(minusMeaning(s, "checking"), null, s);
  });
  it("says what the minus means for the account", () => {
    assert.equal(minusMeaning("-120", "checking"), "Overdrawn by $120.00.");
    assert.equal(minusMeaning("(25)", "credit_card"), "A credit balance: you are owed $25.00.");
    assert.equal(minusMeaning("-10", "investment"), "Below zero: takes $10.00 off your net worth.");
  });
});

describe("sideChangeTurnsSign", () => {
  it("turns what was owned into what is owed, and back", () => {
    assert.equal(sideChangeTurnsSign(1_200_000, "other_asset", "loan"), true);
    assert.equal(sideChangeTurnsSign(-1_200_000, "loan", "other_asset"), true);
  });
  it("keeps a balance that already has the new side's sign", () => {
    assert.equal(sideChangeTurnsSign(-1_200_000, "checking", "loan"), false);
    assert.equal(sideChangeTurnsSign(5_000, "credit_card", "checking"), false);
    assert.equal(sideChangeTurnsSign(0, "other_asset", "loan"), false);
  });
  it("never turns one between two types of the same side", () => {
    for (const cents of [-100, 100]) {
      assert.equal(sideChangeTurnsSign(cents, "checking", "savings"), false);
      assert.equal(sideChangeTurnsSign(cents, "credit_card", "loan"), false);
    }
  });
});
