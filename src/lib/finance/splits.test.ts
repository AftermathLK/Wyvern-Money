import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { followAmount, validateSplits } from "@/lib/finance/splits";

// Expected answers worked out by hand (largest remainder: each part gets total × its share, rounded
// down, then the leftover cents go to the largest remainders, the earlier part first on a tie).
describe("followAmount", () => {
  test("the same total keeps the parts as they are", () => {
    assert.deepEqual(followAmount([-600, -400], -1000), [-600, -400]);
  });

  test("a new total keeps the proportions", () => {
    // A tip: $10.00 split 60/40 becomes $12.00 → $7.20 + $4.80.
    assert.deepEqual(followAmount([-600, -400], -1200), [-720, -480]);
    // Money coming in (a split refund) scales the same way.
    assert.deepEqual(followAmount([300, 200], 1000), [600, 400]);
  });

  test("leftover cents go to the largest remainders and the parts add up", () => {
    // Thirds of $10.00: 333 each, 1¢ left, all remainders equal → the first part.
    assert.deepEqual(followAmount([-100, -100, -100], -1000), [-334, -333, -333]);
    // 7¢ by 50/30/20: 3, 2, 1 rounded down (6), remainders 50, 10, 40 → the first part.
    assert.deepEqual(followAmount([-50, -30, -20], -7), [-4, -2, -1]);
    for (const [parts, total] of [
      [[-333, -333, -334], -1001],
      [[-1, -2, -3, -4], -999_999],
      [[-12_345, -67_890], -1],
    ] as [number[], number][]) {
      const out = followAmount(parts, total);
      if (out) assert.equal(out.reduce((a, b) => a + b, 0), total);
    }
  });

  test("a part that comes to 0¢ stays as 0 while two others are left", () => {
    // 10¢ by 1/499/500: 0, 4, 5 rounded down, remainders 10, 990, 0 → the second part.
    assert.deepEqual(followAmount([-1, -499, -500], -10), [0, -5, -5]);
  });

  test("null when the split can't follow", () => {
    assert.equal(followAmount([-600, -400], 500), null, "the other sign");
    assert.equal(followAmount([-600, -400], 0), null, "zero");
    // 2¢ by 1/999: 0 and 1 rounded down, the leftover cent to the second → one part left.
    assert.equal(followAmount([-1, -999], -2), null, "one part left");
    assert.equal(followAmount([-1000], -1200), null, "a single part");
  });

  test("whatever it returns passes the split rules once its zeros are dropped", () => {
    const out = followAmount([-1, -499, -500], -10)!.filter((p) => p !== 0);
    assert.doesNotThrow(() => validateSplits(-10, out.map((amountCents) => ({ categoryId: null, amountCents }))));
  });
});
