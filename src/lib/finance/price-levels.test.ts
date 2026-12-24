import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addMonths } from "@/lib/dates";
import { priceLevels, samePrice } from "@/lib/finance/price-levels";

/** Monthly charges on the 9th from 2025-11, one amount per month. */
const monthly = (...amounts: number[]) => amounts.map((amountCents, i) => ({ date: `${addMonths("2025-11", i)}-09`, amountCents }));

describe("samePrice", () => {
  test("allows 1% or 5 cents, never a sign flip", () => {
    assert.ok(samePrice(-1_549, -1_552));
    assert.ok(samePrice(-299, -304));
    assert.ok(!samePrice(-299, -305));
    assert.ok(samePrice(-100_000, -100_990));
    assert.ok(!samePrice(-100_000, -101_100));
    assert.ok(!samePrice(-1_549, 1_549));
  });
});

describe("priceLevels", () => {
  test("a steady price is one level, its latest charge the price", () => {
    const r = priceLevels(monthly(-1_549, -1_549, -1_550, -1_549))!;
    assert.equal(r.levels.length, 1);
    assert.equal(r.levels[0].amountCents, -1_549);
    assert.equal(r.levels[0].count, 4);
    assert.equal(r.setAside, 0);
  });

  test("a price rise is two levels, dated by the first charge at the new price", () => {
    const r = priceLevels(monthly(-999, -999, -999, -999, -999, -999, -999, -1_599, -1_599))!;
    assert.deepEqual(
      r.levels.map((l) => [l.amountCents, l.from, l.count]),
      [
        [-999, "2025-11-09", 7],
        [-1_599, "2026-06-09", 2],
      ],
    );
  });

  test("the latest charge counts even alone: a rise that just happened", () => {
    const r = priceLevels(monthly(-1_549, -1_549, -1_549, -1_549, -1_699))!;
    assert.deepEqual(
      r.levels.map((l) => l.amountCents),
      [-1_549, -1_699],
    );
  });

  test("a one-off charge between two equal prices is set aside", () => {
    const r = priceLevels(monthly(-1_000, -1_000, -1_000, -2_500, -1_000, -1_000, -1_000, -1_000))!;
    assert.equal(r.levels.length, 1);
    assert.equal(r.levels[0].count, 7);
    assert.equal(r.setAside, 1);
  });

  test("a prorated first charge and a plan change's prorated charge are set aside", () => {
    assert.deepEqual(
      priceLevels(monthly(-412, -1_299, -1_299, -1_299, -1_299))!.levels.map((l) => l.amountCents),
      [-1_299],
    );
    assert.deepEqual(
      priceLevels(monthly(-1_299, -1_299, -1_299, -1_299, -1_870, -2_299, -2_299, -2_299))!.levels.map((l) => l.amountCents),
      [-1_299, -2_299],
    );
  });

  test("two years of charges with two rises read as three levels", () => {
    const r = priceLevels(monthly(-899, -899, -899, -999, -999, -999, -1_149, -1_149))!;
    assert.deepEqual(
      r.levels.map((l) => l.amountCents),
      [-899, -999, -1_149],
    );
  });

  test("amounts that change every time are not a price", () => {
    assert.equal(priceLevels(monthly(-13_800, -19_250, -26_500, -15_100, -21_000, -17_300)), null);
    assert.equal(priceLevels(monthly(-1_000, -2_000, -1_000, -2_000, -1_000, -2_000)), null);
    assert.equal(priceLevels(monthly(-1_000, -2_000, -1_000)), null);
    assert.equal(priceLevels([]), null);
  });

  test("two charges a year apart are one price or a change", () => {
    const yearly = (a: number, b: number) => [
      { date: "2025-03-01", amountCents: a },
      { date: "2026-03-01", amountCents: b },
    ];
    assert.equal(priceLevels(yearly(-9_900, -9_900))!.levels.length, 1);
    assert.deepEqual(
      priceLevels(yearly(-9_900, -11_900))!.levels.map((l) => l.amountCents),
      [-9_900, -11_900],
    );
  });
});
