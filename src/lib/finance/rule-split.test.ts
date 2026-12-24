import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RuleSplit } from "@/lib/db/schema/types";
import { sumCents } from "@/lib/money";
import { formatBpsPercent, parsePercentBps, planRuleSplit, ruleSplitCategoryIds, sameParts } from "./rule-split";
import { validateSplits } from "./splits";

const pct = (...parts: [string, number][]): RuleSplit => ({ mode: "percent", parts: parts.map(([categoryId, bps]) => ({ categoryId, bps })) });
const fixed = (rest: string, ...parts: [string, number][]): RuleSplit => ({
  mode: "fixed",
  parts: parts.map(([categoryId, cents]) => ({ categoryId, cents })),
  restCategoryId: rest,
});
const amounts = (o: ReturnType<typeof planRuleSplit>) => (o.kind === "split" ? o.parts.map((p) => p.amountCents) : o);

describe("planRuleSplit: percent", () => {
  it("splits 60/40", () => {
    // 1,000 × 60% = 600, × 40% = 400.
    assert.deepEqual(planRuleSplit(pct(["food", 6000], ["home", 4000]), -1000), {
      kind: "split",
      parts: [
        { categoryId: "food", amountCents: -600 },
        { categoryId: "home", amountCents: -400 },
      ],
    });
  });

  it("splits in thirds to the cent", () => {
    // $10.00 at 33.33/33.33/33.34: 333.3, 333.3, 333.4 → 333 each (999), the last cent to the largest remainder (.4).
    assert.deepEqual(amounts(planRuleSplit(pct(["a", 3333], ["b", 3333], ["c", 3334]), -1000)), [-333, -333, -334]);
    // $1.00: 33.33, 33.33, 33.34 → 33 each (99), the cent to the third.
    assert.deepEqual(amounts(planRuleSplit(pct(["a", 3333], ["b", 3333], ["c", 3334]), -100)), [-33, -33, -34]);
  });

  it("gives a one-cent charge to one category instead of splitting it", () => {
    // 1¢ at 50/50: 0.5 and 0.5 → 0 and 0, the cent to the first (equal remainders go in order).
    assert.deepEqual(planRuleSplit(pct(["a", 5000], ["b", 5000]), -1), { kind: "category", categoryId: "a", review: false });
  });

  it("splits a refund the same way, as money in", () => {
    assert.deepEqual(amounts(planRuleSplit(pct(["food", 6000], ["home", 4000]), 2550)), [1530, 1020]);
  });
});

describe("planRuleSplit: fixed amounts plus the rest", () => {
  it("takes the fixed part first", () => {
    // $50.00 charge, $20.00 to gifts: the rest is $30.00.
    assert.deepEqual(planRuleSplit(fixed("groceries", ["gifts", 2000]), -5000), {
      kind: "split",
      parts: [
        { categoryId: "gifts", amountCents: -2000 },
        { categoryId: "groceries", amountCents: -3000 },
      ],
    });
  });

  it("handles two fixed parts with cents", () => {
    // $25.99: $10.00 and $5.50, rest 2,599 − 1,550 = 1,049.
    assert.deepEqual(amounts(planRuleSplit(fixed("c", ["a", 1000], ["b", 550]), -2599)), [-1000, -550, -1049]);
  });

  it("uses one category when the fixed part is the whole charge", () => {
    assert.deepEqual(planRuleSplit(fixed("groceries", ["gifts", 5000]), -5000), { kind: "category", categoryId: "gifts", review: false });
  });

  it("flags a charge smaller than the fixed part for review, in the rest's category", () => {
    assert.deepEqual(planRuleSplit(fixed("groceries", ["gifts", 6000]), -5000), { kind: "category", categoryId: "groceries", review: true });
  });

  it("splits a refund with the refund's sign", () => {
    assert.deepEqual(amounts(planRuleSplit(fixed("groceries", ["gifts", 2000]), 3000)), [2000, 1000]);
  });
});

describe("planRuleSplit always adds up", () => {
  it("to the charge, with parts of its sign, for every amount from 1¢ to $5.00", () => {
    const splits = [pct(["a", 3333], ["b", 3333], ["c", 3334]), pct(["a", 1], ["b", 9999]), pct(["a", 2500], ["b", 2500], ["c", 5000]), fixed("r", ["a", 199], ["b", 1])];
    for (const split of splits) {
      for (const sign of [-1, 1]) {
        for (let n = 1; n <= 500; n++) {
          const o = planRuleSplit(split, sign * n);
          if (o.kind !== "split") continue;
          assert.equal(sumCents(o.parts.map((p) => p.amountCents)), sign * n);
          assert.doesNotThrow(() => validateSplits(sign * n, o.parts));
        }
      }
    }
  });

  it("plans the same parts twice, so a second run finds nothing to change", () => {
    const split = pct(["a", 3333], ["b", 3333], ["c", 3334]);
    const first = planRuleSplit(split, -4199);
    const second = planRuleSplit(split, -4199);
    assert.equal(first.kind, "split");
    assert.equal(second.kind, "split");
    if (first.kind === "split" && second.kind === "split") assert.equal(sameParts(first.parts, second.parts), true);
  });
});

describe("helpers", () => {
  it("reads typed percentages", () => {
    assert.equal(parsePercentBps("60"), 6000);
    assert.equal(parsePercentBps("33.33"), 3333);
    assert.equal(parsePercentBps(" 12,5 % "), 1250);
    assert.equal(parsePercentBps("0.01"), 1);
    for (const bad of ["", "0", "100", "150", "12.345", "abc", "-5"]) assert.equal(parsePercentBps(bad), null, bad);
  });

  it("writes percentages back", () => {
    assert.equal(formatBpsPercent(6000), "60%");
    assert.equal(formatBpsPercent(3333), "33.33%");
    assert.equal(formatBpsPercent(1250), "12.5%");
    assert.equal(formatBpsPercent(1), "0.01%");
  });

  it("lists every category, the rest's last", () => {
    assert.deepEqual(ruleSplitCategoryIds(fixed("r", ["a", 1], ["b", 2])), ["a", "b", "r"]);
  });

  it("compares parts in order", () => {
    const p = [
      { categoryId: "a", amountCents: -1 },
      { categoryId: "b", amountCents: -2 },
    ];
    assert.equal(sameParts(p, [...p]), true);
    assert.equal(sameParts(p, [p[1], p[0]]), false);
    assert.equal(sameParts(p, [p[0]]), false);
  });
});
