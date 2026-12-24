import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sumCents } from "@/lib/money";
import { formatPoints, formatShare, mixFromCurrent, parseShare, planMix, readTargetMix, targetProblem, type ClassValue } from "./target-mix";

const slices = (pairs: [string, number][]): ClassValue[] => pairs.map(([label, valueCents]) => ({ label, valueCents }));
const row = (plan: ReturnType<typeof planMix>, label: string) => plan!.rows.find((r) => r.label === label)!;

describe("planMix", () => {
  test("worked by hand: $50,000 each in stocks and bonds against 60/40", () => {
    const now = slices([
      ["US stocks", 5_000_000],
      ["Bonds", 5_000_000],
    ]);
    const mix = { weights: { "US stocks": 6_000, Bonds: 4_000 }, bandBps: 500 };
    const p = planMix(now, mix)!;
    assert.equal(p.totalCents, 10_000_000);
    assert.deepEqual(
      p.rows.map((r) => [r.label, r.nowBps, r.targetBps, r.driftBps, r.off, r.targetCents, r.moveCents]),
      [
        ["US stocks", 5_000, 6_000, -1_000, true, 6_000_000, 1_000_000],
        ["Bonds", 5_000, 4_000, 1_000, true, 4_000_000, -1_000_000],
      ],
    );
    assert.equal(p.offCount, 2);
    assert.equal(p.maxDriftBps, 1_000);
    assert.equal(p.buyCents, 1_000_000);
    assert.equal(p.sellCents, 1_000_000);
    // Buying alone: bonds at 40% need a total of $125,000, so $25,000 more.
    assert.equal(p.toReachCents, 2_500_000);

    // $10,000 of new money: the target becomes $66,000 / $44,000 and all of it goes to stocks.
    const add = planMix(now, mix, 1_000_000)!;
    assert.deepEqual(
      add.rows.map((r) => [r.targetCents, r.moveCents, r.addCents, r.afterBps]),
      [
        [6_600_000, 1_600_000, 1_000_000, 5_455],
        [4_400_000, -600_000, 0, 4_545],
      ],
    );
    assert.equal(sumCents(add.rows.map((r) => r.moveCents)), 1_000_000);
    assert.equal(add.maxDriftAfterBps, 545);

    // Exactly the amount it said: every class on target.
    const reach = planMix(now, mix, p.toReachCents!)!;
    assert.deepEqual(
      reach.rows.map((r) => [r.addCents, r.afterBps]),
      [
        [2_500_000, 6_000],
        [0, 4_000],
      ],
    );
    assert.equal(reach.maxDriftAfterBps, 0);
  });

  test("the moves add up to zero to the cent, an odd cent included", () => {
    const mix = { weights: { "US stocks": 3_333, International: 3_333, Bonds: 3_334 }, bandBps: 500 };
    const p = planMix(slices([["US stocks", 101]]), mix)!;
    // 101 × (33.33%, 33.33%, 33.34%) by largest remainder: 34, 33, 34.
    assert.deepEqual(
      p.rows.map((r) => [r.label, r.targetCents, r.moveCents]),
      [
        ["US stocks", 34, -67],
        ["International", 33, 33],
        ["Bonds", 34, 34],
      ],
    );
    assert.equal(sumCents(p.rows.map((r) => r.moveCents)), 0);
    assert.equal(p.buyCents, p.sellCents);
  });

  test("new money goes to the classes below target, in proportion to how far below", () => {
    const now = slices([
      ["US stocks", 6_000],
      ["International", 1_000],
      ["Bonds", 3_000],
    ]);
    const mix = { weights: { "US stocks": 4_000, International: 3_000, Bonds: 3_000 }, bandBps: 500 };
    // $120 total: targets $48 / $36 / $36; short $0 / $26 / $6, so $20 splits 26 : 6.
    const p = planMix(now, mix, 2_000)!;
    assert.deepEqual(
      p.rows.map((r) => r.addCents),
      [0, 1_625, 375],
    );
    assert.ok(p.rows.every((r) => r.addCents >= 0));
    assert.equal(sumCents(p.rows.map((r) => r.addCents)), 2_000);
  });

  test("a class with no target is sold off and can't be reached by buying; a target not held is bought", () => {
    const p = planMix(
      slices([
        ["US stocks", 9_000],
        ["Crypto", 1_000],
      ]),
      { weights: { "US stocks": 8_000, International: 2_000 }, bandBps: 500 },
    )!;
    assert.deepEqual(
      p.rows.map((r) => [r.label, r.valueCents, r.targetBps, r.moveCents]),
      [
        ["US stocks", 9_000, 8_000, -1_000],
        ["International", 0, 2_000, 2_000],
        ["Crypto", 1_000, 0, -1_000],
      ],
    );
    assert.equal(p.toReachCents, null);
  });

  test("a drift equal to the band isn't off; on target needs nothing more", () => {
    const p = planMix(
      slices([
        ["US stocks", 6_500],
        ["Bonds", 3_500],
      ]),
      { weights: { "US stocks": 6_000, Bonds: 4_000 }, bandBps: 500 },
    )!;
    assert.equal(p.offCount, 0);
    const on = planMix(slices([["US stocks", 6_000], ["Bonds", 4_000]]), { weights: { "US stocks": 6_000, Bonds: 4_000 }, bandBps: 0 })!;
    assert.equal(on.toReachCents, 0);
    assert.equal(on.buyCents, 0);
    assert.equal(row(on, "Bonds").moveCents, 0);
  });

  test("the money to reach the target is the least whole dollars that do, by the same whole-cent targets", () => {
    // Shares of an odd total: the targets come out as what is held already.
    const thirds = { weights: { "US stocks": 3_333, Bonds: 6_667 }, bandBps: 500 };
    const held = slices([["US stocks", 3_333], ["Bonds", 6_666]]);
    assert.deepEqual([planMix(held, thirds)!.buyCents, planMix(held, thirds)!.toReachCents], [0, 0]);
    // Checked against trying every dollar, over small mixes with odd shares.
    let some = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const at = (k: number, m: number) => (seed * k + (seed % 7) * 13) % m;
      const w = 1 + at(379, 9_999);
      const mix = { weights: { "US stocks": w, Bonds: 10_000 - w }, bandBps: 500 };
      if (w === 10_000) continue;
      const now = slices([["US stocks", 1 + at(97, 900)], ["Bonds", 1 + at(211, 900)]]);
      const said = planMix(now, mix)!.toReachCents!;
      const works = (money: number) => planMix(now, mix, money)!.rows.every((r) => r.moveCents >= 0);
      assert.ok(works(said), `seed ${seed}: ${said} doesn't reach it`);
      if (said > 0) {
        some++;
        assert.ok(!works(0) && (said === 100 || !works(said - 100)), `seed ${seed}: ${said} is more than it takes`);
      }
    }
    assert.ok(some > 100);
  });

  test("labels outside the classes are ignored; repeated ones add up", () => {
    const p = planMix(slices([["US stocks", 500], ["US stocks", 500], ["Gold bars", 999]]), { weights: { "US stocks": 10_000 }, bandBps: 500 })!;
    assert.equal(p.totalCents, 1_000);
    assert.equal(p.rows.length, 1);
  });

  test("nothing to plan: no money, or shares that don't add up to 100%", () => {
    const mix = { weights: { "US stocks": 10_000 }, bandBps: 500 };
    assert.equal(planMix([], mix), null);
    assert.equal(planMix(slices([["US stocks", -500]]), mix), null);
    assert.equal(planMix(slices([["US stocks", 500]]), { weights: { "US stocks": 9_000 }, bandBps: 500 }), null);
    // New money alone is enough to plan with.
    assert.equal(planMix([], mix, 1_000)!.rows[0].addCents, 1_000);
    assert.throws(() => planMix([], mix, -1));
  });
});

describe("helpers", () => {
  test("parseShare: up to two decimals, 0 to 100, blank is 0", () => {
    assert.equal(parseShare("33.33"), 3_333);
    assert.equal(parseShare(" 12.5% "), 1_250);
    assert.equal(parseShare(""), 0);
    assert.equal(parseShare(".5"), 50);
    assert.equal(parseShare("7."), 700);
    assert.equal(parseShare("100"), 10_000);
    for (const bad of ["100.01", "12.345", "-1", "abc", "1,5", "1000"]) assert.equal(parseShare(bad), null, bad);
  });

  test("formatShare", () => {
    assert.deepEqual([1_250, 3_333, 10_000, 5, 50, 1_205, 0].map(formatShare), ["12.5", "33.33", "100", "0.05", "0.5", "12.05", "0"]);
  });

  test("formatPoints: one decimal, as the shares are shown", () => {
    assert.deepEqual([1_066, -612, 500, 5, 4, 0, 10_000].map(formatPoints), ["10.7", "6.1", "5.0", "0.1", "0.0", "0.0", "100.0"]);
  });

  test("targetProblem says how far from 100% it is", () => {
    assert.equal(targetProblem({ weights: { "US stocks": 6_000, Bonds: 4_000 }, bandBps: 500 }), null);
    assert.equal(targetProblem({ weights: { "US stocks": 6_000, Bonds: 3_750 }, bandBps: 500 }), "The shares add up to 97.5%: 2.5 to go.");
    assert.equal(targetProblem({ weights: { "US stocks": 6_300, Bonds: 4_000 }, bandBps: 500 }), "The shares add up to 103%: 3 too many.");
    assert.equal(targetProblem({ weights: {}, bandBps: 500 }), "Give at least one class a share.");
  });

  test("readTargetMix keeps known classes and whole basis points, and the band within its limits", () => {
    assert.deepEqual(readTargetMix({ weights: { "US stocks": 6_000, Bonds: 4_000, Gold: 100, Cash: 0, Crypto: 12.5 }, bandBps: 99_999 }), {
      weights: { "US stocks": 6_000, Bonds: 4_000 },
      bandBps: 2_500,
    });
    assert.deepEqual(readTargetMix({ weights: null, bandBps: "x" }), { weights: {}, bandBps: 500 });
  });

  test("mixFromCurrent: whole percents adding to 100, only classes worth more than zero", () => {
    assert.deepEqual(
      mixFromCurrent(
        slices([
          ["US stocks", 5_000],
          ["International", 3_333],
          ["Bonds", 1_667],
          ["Crypto", -40],
          ["Cash", 0],
        ]),
      ),
      { "US stocks": 5_000, International: 3_300, Bonds: 1_700 },
    );
    assert.deepEqual(mixFromCurrent([]), {});
  });
});
