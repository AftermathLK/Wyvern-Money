import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { plaidBalanceCents } from "@/lib/providers/plaid/balance";

const b = (currentCents: number | null, availableCents: number | null = null, limitCents: number | null = null) => ({ currentCents, availableCents, limitCents });

describe("a Plaid balance as stored", () => {
  test("what a card or loan owes is negative", () => {
    assert.equal(plaidBalanceCents(b(41_000, 9_000, 50_000), true), -41_000);
  });

  test("an overpaid card is money the holder has", () => {
    assert.equal(plaidBalanceCents(b(-5_000, 55_000, 50_000), true), 5_000);
  });

  test("a paid-off card is a plain zero", () => {
    assert.ok(Object.is(plaidBalanceCents(b(0, 50_000, 50_000), true), 0));
  });

  test("available credit is never taken for debt", () => {
    assert.equal(plaidBalanceCents(b(null, 9_000, 50_000), true), -41_000, "the limit less what is left of it");
    assert.equal(plaidBalanceCents(b(null, 9_000), true), null, "nothing to work it out from");
  });

  test("a bank account keeps its sign, and falls back to what is available", () => {
    assert.equal(plaidBalanceCents(b(-2_500, 0), false), -2_500);
    assert.equal(plaidBalanceCents(b(null, 12_300), false), 12_300);
    assert.equal(plaidBalanceCents(b(null), false), null);
    assert.equal(plaidBalanceCents(b(0), false), 0);
  });
});
