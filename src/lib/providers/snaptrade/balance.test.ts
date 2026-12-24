import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { snaptradeBalanceCents, type BalanceInputs } from "@/lib/providers/snaptrade/balance";

const usd = (...cents: number[]) => cents.map((c) => ({ marketValueCents: c, currency: "USD" }));
const input = (netValueCents: number | null, holdings: BalanceInputs["holdings"], skipped = 0): BalanceInputs => ({
  netValueCents,
  currency: "USD",
  holdings,
  skipped,
});
const cents = (i: BalanceInputs) => snaptradeBalanceCents(i)?.cents ?? null;

describe("snaptrade balance", () => {
  test("fresh holdings win over a net value a day behind", () => {
    // Holdings priced today (fund 9,800 + cash 300); net_value still at yesterday's 10,000.
    assert.deepEqual(snaptradeBalanceCents(input(1_000_000, usd(980_000, 30_000))), { cents: 1_010_000, from: "holdings" });
    // In step: the same either way.
    assert.equal(cents(input(1_010_000, usd(980_000, 30_000))), 1_010_000);
  });

  test("holdings that don't cover the account leave net value in charge", () => {
    // Empty or half-loaded positions list.
    assert.deepEqual(snaptradeBalanceCents(input(1_000_000, [])), { cents: 1_000_000, from: "netValue" });
    assert.equal(cents(input(1_000_000, usd(700_000))), 1_000_000);
    // Exactly at the 25% edge still counts; past it doesn't.
    assert.equal(cents(input(1_000_000, usd(750_000))), 750_000);
    assert.equal(cents(input(1_000_000, usd(749_999))), 1_000_000);
    // A future or CFD was left out of the holdings.
    assert.equal(cents(input(1_000_000, usd(1_010_000), 1)), 1_000_000);
    // Holdings in another currency can't be summed with the account's.
    assert.equal(cents(input(1_000_000, [...usd(500_000), { marketValueCents: 510_000, currency: "CAD" }])), 1_000_000);
  });

  test("whatever there is when one side is missing", () => {
    assert.deepEqual(snaptradeBalanceCents(input(1_000_000, null)), { cents: 1_000_000, from: "netValue" });
    assert.deepEqual(snaptradeBalanceCents(input(null, usd(400_000, 2_500))), { cents: 402_500, from: "holdings" });
    assert.equal(snaptradeBalanceCents(input(null, null)), null);
  });

  test("small accounts get a dollar of slack; margin debt keeps its sign", () => {
    assert.equal(cents(input(0, usd(80))), 80);
    assert.equal(cents(input(0, usd(500))), 0);
    // Stocks 12,000 on 2,000 of margin: the cash holding is negative.
    assert.equal(cents(input(990_000, usd(1_200_000, -200_000))), 1_000_000);
  });
});
