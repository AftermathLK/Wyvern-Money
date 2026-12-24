import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  alertCrossing,
  cardmarketKeyFor,
  cardUnitCents,
  decimalToScaled,
  fineOunceMicro,
  marketValues,
  marketWorth,
  metalUnitCents,
  parsePurity,
  PricingInputError,
  priceKey,
  shouldRecord,
  spotCents,
  unitFrom,
  variantLabel,
  type ItemAlert,
} from "./collectible-prices";
import { soldInYear, splitItem, splitLines, sumLines, type ItemFacts } from "./collections";

describe("decimals", () => {
  it("scales a decimal string, half up past the scale", () => {
    assert.equal(decimalToScaled("3743.699951", 6), 3_743_699_951n);
    assert.equal(decimalToScaled("1.5", 0), 2n);
    assert.equal(decimalToScaled("1.49", 1), 15n);
    assert.equal(decimalToScaled(".5", 2), 50n);
    assert.equal(decimalToScaled("1,000", 0), 1000n);
    assert.equal(decimalToScaled("abc", 2), null);
    assert.equal(decimalToScaled(".", 2), null);
    assert.equal(decimalToScaled("-1", 2), null);
  });
});

describe("metals", () => {
  it("reads purity as a fraction, a percent or a fineness", () => {
    assert.equal(parsePurity("0.999"), 999_000);
    assert.equal(parsePurity(".9999"), 999_900);
    assert.equal(parsePurity("1"), 1_000_000);
    assert.equal(parsePurity("90%"), 900_000);
    assert.equal(parsePurity("91.67%"), 916_700);
    assert.equal(parsePurity("999"), 999_000);
    assert.equal(parsePurity("916.7"), 916_700);
    for (const bad of ["", "0", "abc", "101%", "1001", "-0.9"]) assert.throws(() => parsePurity(bad), PricingInputError, bad);
  });

  it("works out the fine weight in millionths of a troy ounce", () => {
    assert.equal(fineOunceMicro("1", "oz", 999_000), 999_000);
    assert.equal(fineOunceMicro("0.1", "oz", 1_000_000), 100_000);
    // A troy ounce is 31.1034768 g, so that many grams of pure metal is one ounce, and half of it half.
    assert.equal(fineOunceMicro("31.1034768", "g", 1_000_000), 1_000_000);
    assert.equal(fineOunceMicro("15.5517384", "g", 1_000_000), 500_000);
    // 1 g pure = 1/31.1034768 oz = 0.0321507466 oz → 32,151 µoz (half up).
    assert.equal(fineOunceMicro("1", "g", 1_000_000), 32_151);
    assert.throws(() => fineOunceMicro("0", "oz", 999_000), PricingInputError);
    assert.throws(() => fineOunceMicro("x", "g", 999_000), PricingInputError);
  });

  it("prices one at the ounce price × fine weight, half up to the cent", () => {
    assert.equal(spotCents("3743.699951"), 374_370);
    assert.equal(spotCents("1.005"), 101);
    assert.equal(spotCents("0"), null);
    assert.equal(spotCents("n/a"), null);
    // 3,743.70 × 0.999 = 3,739.9563 → $3,739.96
    assert.equal(metalUnitCents(374_370, 999_000), 373_996);
    // 43.68 × 0.773 = 33.76464 → $33.76; a 90% silver dime (0.0723 fine oz) at $43.68 → $3.158 → $3.16
    assert.equal(metalUnitCents(4_368, 773_000), 3_376);
    assert.equal(metalUnitCents(4_368, 72_300), 316);
    // A half cent rounds up: $1.00 × 0.005 oz = 0.5¢ → 1¢
    assert.equal(metalUnitCents(100, 5_000), 1);
    assert.equal(unitFrom({ source: "metal", metal: "gold", weight: "1", unit: "oz", purity: ".999", fineOzMicro: 999_000 }, 374_370), 373_996);
    assert.equal(unitFrom({ source: "tcgdex", cardId: "swsh3-136", variant: "normal", label: "" }, 26), 26);
  });
});

describe("cards", () => {
  it("takes the dollar price, else euros at the rate", () => {
    assert.equal(cardUnitCents({ usdCents: 39, eurCents: 34 }, "1.0790979"), 39);
    // €0.11 × 1.0790979 = $0.1187 → 12¢
    assert.equal(cardUnitCents({ usdCents: null, eurCents: 11 }, "1.0790979"), 12);
    assert.equal(cardUnitCents({ usdCents: 0, eurCents: 200 }, "1.05"), 210);
    assert.equal(cardUnitCents({ usdCents: null, eurCents: 11 }, null), null);
    assert.equal(cardUnitCents({ usdCents: null, eurCents: null }, "1.1"), null);
  });

  it("rounds a half cent up and never publishes an unsafe quote", () => {
    assert.equal(cardUnitCents({ usdCents: null, eurCents: 5 }, "1.1"), 6);
    assert.equal(cardUnitCents({ usdCents: null, eurCents: Number.MAX_SAFE_INTEGER }, "1.1"), null);
    assert.equal(spotCents("90071992547409.92"), null);
    assert.throws(() => metalUnitCents(Number.MAX_SAFE_INTEGER, 2_000_000));
  });

  it("names printings and picks Cardmarket's matching figure", () => {
    assert.equal(variantLabel("tcgdex", "reverse-holofoil"), "Reverse holofoil");
    assert.equal(variantLabel("tcgdex", "some-new-kind"), "Some new kind");
    assert.equal(variantLabel("scryfall", "etched"), "Etched foil");
    assert.equal(cardmarketKeyFor("normal"), "trend");
    assert.equal(cardmarketKeyFor("reverse-holofoil"), "trend-holo");
    assert.equal(cardmarketKeyFor("1st-edition-holofoil"), "trend-holo");
    assert.deepEqual(priceKey({ source: "scryfall", cardId: "x", variant: "foil", label: "" }), { source: "scryfall", cardId: "x", variant: "foil" });
    assert.deepEqual(priceKey({ source: "metal", metal: "silver", weight: "1", unit: "oz", purity: "1", fineOzMicro: 1 }), { source: "metal", cardId: "silver", variant: "oz" });
  });
});

describe("recording and alerts", () => {
  it("records a worth when there's none or it moved 1% or more", () => {
    assert.equal(marketWorth(373_996, 3), 1_121_988);
    assert.equal(shouldRecord(null, 500), true);
    assert.equal(shouldRecord(1_000, 1_000), false);
    assert.equal(shouldRecord(1_000, 1_009), false);
    assert.equal(shouldRecord(1_000, 1_010), true);
    assert.equal(shouldRecord(1_000, 990), true);
    assert.equal(shouldRecord(1_000, 991), false);
    assert.equal(shouldRecord(0, 9), false, "under 10¢");
    assert.equal(shouldRecord(0, 10), true);
    assert.equal(shouldRecord(26, 35), false, "35% but 9¢");
    assert.equal(shouldRecord(26, 36), true);
  });

  it("adds the market worth to an item's values when it should", () => {
    const pricing = { source: "tcgdex" as const, cardId: "swsh3-136", variant: "normal", label: "" };
    const facts: ItemFacts = { quantity: 3, boughtOn: "2026-01-01", costCents: 90, otherCostsCents: 0, values: [], soldOn: null, salePriceCents: null, sellingCostsCents: null };
    const at = (usdCents: number, day = "2026-12-10") => ({ day, usdCents });
    const first = marketValues(facts, pricing, at(26), "2026-12-12")!;
    assert.deepEqual(first, [{ on: "2026-12-12", cents: 78, market: { per: 26, qty: 3, day: "2026-12-10", key: "tcgdex|swsh3-136|normal" } }]);
    const held = { ...facts, values: first };
    assert.equal(marketValues(held, pricing, at(26, "2026-12-13"), "2026-12-13"), null, "same price");
    assert.equal(marketValues(held, pricing, at(29), "2026-12-13"), null, "9¢ on the whole: too small");
    assert.equal(marketValues(held, pricing, at(30), "2026-12-13")!.at(-1)!.cents, 90, "12¢ and 15%");
    assert.equal(marketValues(held, pricing, at(27), "2026-12-13", true)!.at(-1)!.cents, 81, "forced");
    // The quantity changed since: replaced at once.
    assert.equal(marketValues({ ...held, quantity: 4 }, pricing, at(26), "2026-12-13")!.at(-1)!.cents, 104);
    // Following the market replaces a typed worth at once; today's entry is replaced, not added.
    const typed = { ...facts, values: [{ on: "2026-12-13", cents: 80 }] };
    assert.deepEqual(marketValues(typed, pricing, at(26), "2026-12-13"), [{ on: "2026-12-13", cents: 78, market: { per: 26, qty: 3, day: "2026-12-10", key: "tcgdex|swsh3-136|normal" } }]);
    // A metal's entry keeps its fine weight, so the books check can price it again.
    const gold = { source: "metal" as const, metal: "gold" as const, weight: "1", unit: "oz" as const, purity: ".999", fineOzMicro: 999_000 };
    assert.deepEqual(marketValues(facts, gold, at(374_370), "2026-12-13")!.at(-1)!.market, { per: 373_996, qty: 3, day: "2026-12-10", key: "metal|gold|oz", fine: 999_000 });
    assert.equal(marketValues({ ...facts, soldOn: "2026-12-01", salePriceCents: 1, sellingCostsCents: 0 }, pricing, at(26), "2026-12-13"), null);
    assert.equal(marketValues(facts, pricing, null, "2026-12-13"), null);
  });

  it("sends one per crossing, only for prices after the alert was set", () => {
    const alert: ItemAlert = { userId: "u", above: 10_000, below: 5_000, setOn: "2026-12-01" };
    const p = (day: string, cents: number) => ({ day, cents });
    assert.equal(alertCrossing(alert, p("2026-12-02", 9_999), p("2026-12-03", 10_000)), "above");
    assert.equal(alertCrossing(alert, p("2026-12-02", 10_000), p("2026-12-03", 10_500)), null, "already above");
    assert.equal(alertCrossing(alert, p("2026-12-02", 5_001), p("2026-12-03", 5_000)), "below");
    assert.equal(alertCrossing(alert, p("2026-12-02", 4_000), p("2026-12-03", 3_000)), null, "already below");
    assert.equal(alertCrossing(alert, p("2026-11-30", 9_000), p("2026-12-01", 11_000)), null, "on the day it was set");
    assert.equal(alertCrossing(alert, null, p("2026-12-03", 11_000)), null, "no earlier price");
    assert.equal(alertCrossing({ ...alert, above: null }, p("2026-12-02", 9_000), p("2026-12-03", 11_000)), null);
    // A jump straight through both lines can only be one of them: above wins.
    assert.equal(alertCrossing({ ...alert, above: 6_000, below: 7_000 }, p("2026-12-02", 5_000), p("2026-12-03", 6_500)), "above");
  });
});

describe("cost lines", () => {
  const coins: ItemFacts = {
    quantity: 3,
    boughtOn: "2025-01-10",
    costCents: 10_000,
    otherCostsCents: 1_001,
    values: [
      { on: "2025-06-01", cents: 300, market: { per: 100, qty: 3, day: "2025-06-01", key: "metal|silver|oz", fine: 1_000_000 } },
      { on: "2025-07-01", cents: 1_000 },
    ],
    soldOn: null,
    salePriceCents: null,
    sellingCostsCents: null,
  };
  const lines = [
    { kind: "other" as const, cents: 1_000, label: "Grading (PSA)" },
    { kind: "other" as const, cents: 1, label: "Tax" },
  ];

  it("adds up a kind of cost", () => {
    assert.equal(sumLines([...lines, { kind: "selling", cents: 50 }], "other"), 1_001);
    assert.equal(sumLines(lines, "selling"), 0);
  });

  it("shares each line by quantity and leaves out shares of nothing", () => {
    const s = splitLines(lines, 1, 3);
    // 1,000 by 1:2 → 333.33 / 666.67 → 333 / 667; 1 by 1:2 → 0 / 1.
    assert.deepEqual(
      s.part.map((l) => l.cents),
      [333],
    );
    assert.deepEqual(
      s.rest.map((l) => l.cents),
      [667, 1],
    );
    assert.equal(s.rest[1].label, "Tax");
  });

  it("splits an item by its lines, and market values stay price × quantity", () => {
    const { part, rest, lines: l } = splitItem(coins, 1, lines);
    assert.equal(part.otherCostsCents, 333);
    assert.equal(rest.otherCostsCents, 668);
    assert.equal(part.otherCostsCents + rest.otherCostsCents, coins.otherCostsCents);
    assert.equal(l.part.length + l.rest.length, 3);
    assert.deepEqual(part.values, [
      { on: "2025-06-01", cents: 100, market: { per: 100, qty: 1, day: "2025-06-01", key: "metal|silver|oz", fine: 1_000_000 } },
      { on: "2025-07-01", cents: 333 },
    ]);
    assert.deepEqual(rest.values, [
      { on: "2025-06-01", cents: 200, market: { per: 100, qty: 2, day: "2025-06-01", key: "metal|silver|oz", fine: 1_000_000 } },
      { on: "2025-07-01", cents: 667 },
    ]);
    // Without lines the total is shared as before.
    const plain = splitItem(coins, 1);
    assert.equal(plain.part.otherCostsCents + plain.rest.otherCostsCents, 1_001);
    assert.equal(plain.part.otherCostsCents, 334);
  });

  it("drops the price of one when the quantity changed since it was counted", () => {
    const edited = { ...coins, quantity: 4 };
    const { part } = splitItem(edited, 1);
    assert.deepEqual(part.values[0], { on: "2025-06-01", cents: 75 });
  });

  it("lists cost and other costs apart on Taxes", () => {
    const sold = { ...coins, quantity: 1, soldOn: "2026-02-01", salePriceCents: 9_000, sellingCostsCents: 500, values: [] };
    const y = soldInYear([sold], 2026);
    assert.equal(y.rows[0].cost, 10_000);
    assert.equal(y.rows[0].otherCosts, 1_001);
    assert.equal(y.rows[0].basis, 11_001);
    assert.equal(y.rows[0].gain, 9_000 - 500 - 11_001);
    assert.equal(y.all.cost + y.all.otherCosts, y.all.basis);
  });
});
