import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays } from "@/lib/dates";
import { collectiblesSoldCsv } from "./tax-csv";
import {
  anniversary,
  balanceOn,
  balanceRows,
  checkDay,
  collectionTotals,
  CollectionInputError,
  costBasis,
  heldOverAYear,
  historyStartFor,
  normalizeValues,
  parseItemMoney,
  saleGain,
  soldInYear,
  splitItem,
  valueOn,
  type ItemFacts,
} from "./collections";

const item = (o: Partial<ItemFacts> = {}): ItemFacts => ({
  quantity: 1,
  boughtOn: "2026-03-10",
  costCents: 4_000,
  otherCostsCents: 0,
  values: [],
  soldOn: null,
  salePriceCents: null,
  sellingCostsCents: null,
  ...o,
});

describe("an item's value over time", () => {
  // Bought 10 Mar for $40.00, typed $55.00 on 1 Jun and $70.00 on 1 Sep, sold 15 Nov.
  const card = item({
    values: [
      { on: "2026-06-01", cents: 5_500 },
      { on: "2026-09-01", cents: 7_000 },
    ],
    soldOn: "2026-11-15",
    salePriceCents: 8_000,
    sellingCostsCents: 1_040,
  });
  it("is nothing before the purchase and from the sale day", () => {
    assert.equal(valueOn(card, "2026-03-09"), 0);
    assert.equal(valueOn(card, "2026-11-15"), 0);
    assert.equal(valueOn(card, "2026-12-01"), 0);
  });
  it("is its cost until a value is typed, then each typed value from its day", () => {
    assert.equal(valueOn(card, "2026-03-10"), 4_000);
    assert.equal(valueOn(card, "2026-05-31"), 4_000);
    assert.equal(valueOn(card, "2026-06-01"), 5_500);
    assert.equal(valueOn(card, "2026-08-31"), 5_500);
    assert.equal(valueOn(card, "2026-11-14"), 7_000);
  });
  it("gain = proceeds − selling costs − cost with other costs", () => {
    // 80.00 − 10.40 − 40.00 = 29.60
    assert.equal(saleGain(card), 2_960);
    assert.equal(saleGain(item({ otherCostsCents: 1_250, soldOn: "2026-04-01", salePriceCents: 5_000, sellingCostsCents: 650 })), 5_000 - 650 - 4_000 - 1_250);
    assert.equal(saleGain(item()), null);
    assert.equal(costBasis(item({ otherCostsCents: 399 })), 4_399);
  });
});

describe("typed values", () => {
  it("keep one per day in order, only from the purchase to before the sale", () => {
    const v = normalizeValues(
      [
        { on: "2026-07-01", cents: 3 },
        { on: "2026-02-01", cents: 1 },
        { on: "2026-05-01", cents: 2 },
        { on: "2026-05-01", cents: 9 },
        { on: "2026-08-01", cents: 4 },
      ],
      "2026-03-01",
      "2026-08-01",
    );
    assert.deepEqual(v, [
      { on: "2026-05-01", cents: 9 },
      { on: "2026-07-01", cents: 3 },
    ]);
  });
  it("a value typed on the purchase day replaces the cost from that day", () => {
    assert.equal(valueOn(item({ values: [{ on: "2026-03-10", cents: 6_000 }] }), "2026-03-10"), 6_000);
  });
});

describe("a collection's balance", () => {
  // A: bought 1 Feb $100.00, worth $150.00 from 1 Apr. B: bought 1 Mar $20.00, sold 1 May. C: bought 1 Jun $5.00.
  const a = item({ boughtOn: "2026-02-01", costCents: 10_000, values: [{ on: "2026-04-01", cents: 15_000 }] });
  const b = item({ boughtOn: "2026-03-01", costCents: 2_000, soldOn: "2026-05-01", salePriceCents: 2_500, sellingCostsCents: 0 });
  const c = item({ boughtOn: "2026-06-01", costCents: 500 });
  const items = [a, b, c];
  const today = "2026-07-15";

  it("is the sum of its items on each day", () => {
    assert.equal(balanceOn(items, "2026-01-31"), 0);
    assert.equal(balanceOn(items, "2026-02-01"), 10_000);
    assert.equal(balanceOn(items, "2026-03-01"), 12_000);
    assert.equal(balanceOn(items, "2026-04-01"), 17_000);
    assert.equal(balanceOn(items, "2026-05-01"), 15_000);
    assert.equal(balanceOn(items, "2026-06-01"), 15_500);
  });

  it("stores a row on the start, each change and today", () => {
    const start = historyStartFor(items, null, today);
    assert.equal(start, "2026-01-31");
    assert.deepEqual(balanceRows(items, start, today), [
      { date: "2026-01-31", cents: 0 },
      { date: "2026-02-01", cents: 10_000 },
      { date: "2026-03-01", cents: 12_000 },
      { date: "2026-04-01", cents: 17_000 },
      { date: "2026-05-01", cents: 15_000 },
      { date: "2026-06-01", cents: 15_500 },
      { date: "2026-07-15", cents: 15_500 },
    ]);
  });

  it("carried forward, the rows give the balance on every day", () => {
    const start = historyStartFor(items, null, today);
    const rows = new Map(balanceRows(items, start, today).map((r) => [r.date, r.cents]));
    let carried = 0;
    for (let d = start; d <= today; d = addDays(d, 1)) {
      carried = rows.get(d) ?? carried;
      assert.equal(carried, balanceOn(items, d), d);
    }
  });

  it("doesn't start before the household's own history", () => {
    assert.equal(historyStartFor(items, "2026-03-15", today), "2026-03-15");
    assert.deepEqual(balanceRows(items, "2026-03-15", today)[0], { date: "2026-03-15", cents: 12_000 });
    assert.equal(historyStartFor(items, "2026-01-01", today), "2026-01-31");
    assert.equal(historyStartFor([], "2026-01-01", today), today);
    assert.deepEqual(balanceRows([], today, today), [{ date: today, cents: 0 }]);
  });

  it("totals what's held and what was sold", () => {
    assert.deepEqual(collectionTotals(items, today), {
      held: 2,
      units: 2,
      value: 15_500,
      basis: 10_500,
      unrealized: 5_000,
      sold: 1,
      realized: 500,
    });
  });
});

describe("held over a year", () => {
  it("means sold after the first anniversary", () => {
    assert.equal(heldOverAYear("2025-03-10", "2026-03-10"), false);
    assert.equal(heldOverAYear("2025-03-10", "2026-03-11"), true);
    assert.equal(heldOverAYear("2025-12-31", "2026-12-31"), false);
    assert.equal(heldOverAYear("2025-12-31", "2027-01-01"), true);
  });
  it("a leap day's anniversary is Feb 28", () => {
    assert.equal(anniversary("2024-02-29"), "2025-02-28");
    assert.equal(heldOverAYear("2024-02-29", "2025-02-28"), false);
    assert.equal(heldOverAYear("2024-02-29", "2025-03-01"), true);
  });
});

describe("selling part of an item", () => {
  // 3 coins for $100.00 + $10.00 shipping, typed at $200.00: one sold.
  const coins = item({ quantity: 3, costCents: 10_000, otherCostsCents: 1_000, values: [{ on: "2026-05-01", cents: 20_000 }] });
  it("shares cost, other costs and values by quantity to the cent", () => {
    const { part, rest } = splitItem(coins, 1);
    assert.equal(part.quantity, 1);
    assert.equal(rest.quantity, 2);
    assert.equal(part.costCents + rest.costCents, 10_000);
    assert.equal(part.costCents, 3_333);
    assert.equal(rest.costCents, 6_667);
    assert.equal(part.otherCostsCents, 333);
    assert.equal(rest.otherCostsCents, 667);
    assert.deepEqual(part.values, [{ on: "2026-05-01", cents: 6_667 }]);
    assert.deepEqual(rest.values, [{ on: "2026-05-01", cents: 13_333 }]);
    assert.equal(part.values[0].cents + rest.values[0].cents, 20_000);
  });
  it("needs a part smaller than the whole", () => {
    assert.throws(() => splitItem(coins, 3));
    assert.throws(() => splitItem(coins, 0));
  });
});

describe("collectibles sold in a year", () => {
  const rows = [
    item({ boughtOn: "2024-01-05", costCents: 1_000, otherCostsCents: 200, soldOn: "2026-02-01", salePriceCents: 5_000, sellingCostsCents: 650 }),
    item({ boughtOn: "2026-01-10", costCents: 3_000, soldOn: "2026-06-01", salePriceCents: 2_000, sellingCostsCents: 300 }),
    item({ boughtOn: "2025-06-01", costCents: 800, soldOn: "2026-04-01", salePriceCents: 1_200, sellingCostsCents: 0 }),
    item({ boughtOn: "2025-01-01", costCents: 100, soldOn: "2025-12-01", salePriceCents: 900, sellingCostsCents: 0 }),
    item({ boughtOn: "2025-01-01", costCents: 100 }),
  ];
  it("lists the year's sales, a year or less first, with totals that add up", () => {
    const y = soldInYear(rows, 2026);
    assert.equal(y.rows.length, 3);
    assert.deepEqual(
      y.rows.map((r) => [r.soldOn, r.longTerm, r.gain]),
      [
        ["2026-04-01", false, 400],
        ["2026-06-01", false, -1_300],
        ["2026-02-01", true, 3_150],
      ],
    );
    assert.deepEqual(y.short, { count: 2, proceeds: 3_200, sellingCosts: 300, cost: 3_800, otherCosts: 0, basis: 3_800, gain: -900 });
    assert.deepEqual(y.long, { count: 1, proceeds: 5_000, sellingCosts: 650, cost: 1_000, otherCosts: 200, basis: 1_200, gain: 3_150 });
    assert.deepEqual(y.all, { count: 3, proceeds: 8_200, sellingCosts: 950, cost: 4_800, otherCosts: 200, basis: 5_000, gain: 2_250 });
    assert.equal(y.all.proceeds - y.all.sellingCosts - y.all.basis, y.all.gain);
  });
  it("writes the CSV with each term's total and the year's", () => {
    const named = rows.map((r, i) => ({ ...r, collection: "Coins", kind: "coin" as const, name: `=Coin ${i}`, setName: null, number: null, grade: "MS65", quantity: 1 }));
    const lines = collectiblesSoldCsv(soldInYear(named, 2026)).trimEnd().split(/\r?\n/);
    assert.equal(lines.length, 7);
    assert.ok(lines[0].startsWith('\uFEFF"Term","Collection","Item",'));
    // 2025-06-01 to 2026-04-01 is 304 days; 12.00 − 0.00 − 8.00 = 4.00; a formula-looking name gets a leading '.
    assert.equal(lines[1], `"Held a year or less","Coins","'=Coin 2","Coin",,,"MS65",1,"2025-06-01","2026-04-01",304,12.00,0.00,8.00,0.00,8.00,4.00`);
    assert.equal(lines[3], `"Held a year or less",,"Total",,,,,2,,,,32.00,3.00,38.00,0.00,38.00,-9.00`);
    // 2024 is a leap year: 366 + 365 + 27 = 758 days.
    // Cost 10.00 + other costs 2.00 = 12.00 with other costs.
    assert.equal(lines[4], `"Held over a year","Coins","'=Coin 0","Coin",,,"MS65",1,"2024-01-05","2026-02-01",758,50.00,6.50,10.00,2.00,12.00,31.50`);
    assert.equal(lines[5], `"Held over a year",,"Total",,,,,1,,,,50.00,6.50,10.00,2.00,12.00,31.50`);
    assert.equal(lines[6], `"All",,"Total",,,,,3,,,,82.00,9.50,48.00,2.00,50.00,22.50`);
  });
});

describe("typed input", () => {
  it("money: two decimals, not negative, empty means the default", () => {
    assert.equal(parseItemMoney("12.50", "Cost"), 1_250);
    assert.equal(parseItemMoney("$1,234", "Cost"), 123_400);
    assert.equal(parseItemMoney("", "Cost"), 0);
    assert.equal(parseItemMoney(" ", "Worth", null), null);
    assert.throws(() => parseItemMoney("1.234", "Cost"), CollectionInputError);
    assert.throws(() => parseItemMoney("-3", "Cost"), CollectionInputError);
    assert.throws(() => parseItemMoney("abc", "Cost"), CollectionInputError);
    assert.throws(() => parseItemMoney("20000000", "Cost"), CollectionInputError);
  });
  it("days: real, not in the future, not before 1900", () => {
    assert.equal(checkDay("2026-03-10", "Bought", "2026-12-12"), "2026-03-10");
    assert.throws(() => checkDay("2026-12-13", "Bought", "2026-12-12"), CollectionInputError);
    assert.throws(() => checkDay("1899-12-31", "Bought", "2026-12-12"), CollectionInputError);
    assert.throws(() => checkDay("2026-02-30", "Bought", "2026-12-12"), CollectionInputError);
  });
});
