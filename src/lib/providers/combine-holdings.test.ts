import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { combineHoldings } from "./combine-holdings";
import type { NormalizedHolding } from "./types";

const holding = (over: Partial<NormalizedHolding>): NormalizedHolding => ({
  accountExternalId: "a",
  securityKey: "TEST",
  ticker: "TEST",
  name: "Test fund",
  securityType: "etf",
  quantity: "1.000000",
  price: "100.000000",
  marketValueCents: 10_000,
  costBasisCents: 9_000,
  currency: "USD",
  raw: { n: 1 },
  ...over,
});

describe("combineHoldings", () => {
  it("adds up a security listed twice", () => {
    const [one, other, ...rest] = combineHoldings([
      holding({}),
      holding({ securityKey: "OTHER" }),
      holding({ quantity: "2.500001", marketValueCents: 25_000, costBasisCents: 20_000, price: "100.010000", raw: { n: 2 } }),
    ], "USD");
    assert.equal(rest.length, 0);
    assert.equal(other.securityKey, "OTHER");
    assert.equal(one.quantity, "3.500001");
    assert.equal(one.marketValueCents, 35_000);
    assert.equal(one.costBasisCents, 29_000);
    assert.equal(one.price, "100.010000");
    assert.deepEqual(one.raw, [{ n: 1 }, { n: 2 }]);
  });
  it("doesn't guess a cost one of them lacks, and leaves single ones as they are", () => {
    assert.equal(combineHoldings([holding({}), holding({ costBasisCents: null })], "USD")[0].costBasisCents, null);
    const lone = holding({});
    assert.equal(combineHoldings([lone], "EUR")[0], lone);
  });
  it("never adds two currencies", () => {
    const out = combineHoldings([holding({}), holding({ currency: "CAD", marketValueCents: 13_000 }), holding({ currency: "CAD", marketValueCents: 1_000 })], "USD");
    assert.deepEqual(out.map((h) => [h.securityKey, h.currency, h.marketValueCents, h.ticker]), [["TEST", "USD", 10_000, "TEST"], ["TEST:CAD", "CAD", 14_000, "TEST"]]);
  });
});
