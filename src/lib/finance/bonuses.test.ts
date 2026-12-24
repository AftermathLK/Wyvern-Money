import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bonusMonthsAhead, bonusParts, bonusTotals, debtLumps, goalLumps, mergeParts, nextBonusMonth, placeKey, type PlannedBonus } from "./bonuses";

// Invented amounts.

const DEC = "2026-12";
const CARD = "11111111-1111-4111-8111-111111111111";
const GOAL = "22222222-2222-4222-8222-222222222222";

const bonus = (o: Partial<PlannedBonus>): PlannedBonus => ({ id: "b", name: "Bonus", month: "2027-03", yearly: false, amountCents: 100_000, parts: [], ...o });

describe("when a bonus is next expected", () => {
  test("its own month, this one included", () => {
    assert.equal(nextBonusMonth({ month: "2027-03", yearly: false }, DEC), "2027-03");
    assert.equal(nextBonusMonth({ month: DEC, yearly: false }, DEC), DEC);
    assert.equal(nextBonusMonth({ month: DEC, yearly: true }, DEC), DEC);
  });

  test("once its month has passed, a yearly one comes back and a one-time one doesn't", () => {
    assert.equal(nextBonusMonth({ month: "2026-11", yearly: true }, DEC), "2027-11");
    assert.equal(nextBonusMonth({ month: "2024-02", yearly: true }, DEC), "2027-02");
    assert.equal(nextBonusMonth({ month: "2026-11", yearly: false }, DEC), null);
  });

  test("every month ahead", () => {
    assert.deepEqual(bonusMonthsAhead({ month: "2027-03", yearly: false }, DEC, "2030-12"), ["2027-03"]);
    assert.deepEqual(bonusMonthsAhead({ month: "2026-03", yearly: true }, DEC, "2029-12"), ["2027-03", "2028-03", "2029-03"]);
    assert.deepEqual(bonusMonthsAhead({ month: "2027-03", yearly: true }, DEC, "2027-02"), []);
    assert.deepEqual(bonusMonthsAhead({ month: "2026-03", yearly: false }, DEC, "2029-12"), []);
  });
});

describe("parts", () => {
  test("stored parts that don't read are dropped", () => {
    assert.deepEqual(bonusParts(null), []);
    assert.deepEqual(bonusParts("x"), []);
    assert.deepEqual(
      bonusParts([
        { kind: "plan", id: null, cents: 100 },
        { kind: "plan", id: CARD, cents: 100 }, // the plan has no id
        { kind: "debt", id: null, cents: 100 }, // a debt needs one
        { kind: "goal", id: GOAL, cents: 0 },
        { kind: "goal", id: GOAL, cents: 1.5 },
        { kind: "trip", id: GOAL, cents: 100 },
        { kind: "goal", id: GOAL, cents: 250 },
      ]),
      [
        { kind: "plan", id: null, cents: 100 },
        { kind: "goal", id: GOAL, cents: 250 },
      ],
    );
  });

  test("two parts to one place are added up", () => {
    assert.deepEqual(
      mergeParts([
        { kind: "debt", id: CARD, cents: 100 },
        { kind: "goal", id: GOAL, cents: 5 },
        { kind: "debt", id: CARD, cents: 50 },
      ]),
      [
        { kind: "debt", id: CARD, cents: 150 },
        { kind: "goal", id: GOAL, cents: 5 },
      ],
    );
    assert.equal(placeKey({ kind: "plan", id: null }), "plan");
    assert.equal(placeKey({ kind: "debt", id: CARD }), `debt:${CARD}`);
  });
});

describe("where the money goes", () => {
  const parts = [
    { kind: "plan" as const, id: null, cents: 40_000 },
    { kind: "debt" as const, id: CARD, cents: 30_000 },
    { kind: "goal" as const, id: GOAL, cents: 20_000 },
  ];

  test("debt payments: the plan's and one debt's, never a goal's", () => {
    assert.deepEqual(debtLumps([bonus({ parts })], DEC), [
      { month: "2027-03", cents: 40_000, debtId: null },
      { month: "2027-03", cents: 30_000, debtId: CARD },
    ]);
    assert.deepEqual(debtLumps([bonus({ parts: [parts[2]] })], DEC), []);
  });

  test("a yearly one pays every year; one whose month passed pays nothing", () => {
    const yearly = debtLumps([bonus({ yearly: true, parts: [parts[0]] })], DEC);
    assert.deepEqual(yearly.slice(0, 3).map((l) => l.month), ["2027-03", "2028-03", "2029-03"]);
    assert.equal(yearly.length, 100);
    assert.deepEqual(debtLumps([bonus({ month: "2026-11", parts })], DEC), []);
  });

  test("a goal's money, soonest first, from every bonus", () => {
    const later = bonus({ month: "2027-06", parts: [parts[2]] });
    assert.deepEqual(goalLumps([later, bonus({ parts })], GOAL, DEC), [
      { month: "2027-03", cents: 20_000 },
      { month: "2027-06", cents: 20_000 },
    ]);
    assert.deepEqual(goalLumps([later], CARD, DEC), []);
  });

  test("totals over the next 12 months", () => {
    const t = bonusTotals(
      [
        bonus({ amountCents: 100_000, yearly: true, parts }), // Mar 2027
        bonus({ amountCents: 50_000, month: "2027-11" }), // the 12th month
        bonus({ amountCents: 70_000, month: "2027-12", parts: [parts[0]] }), // the 13th
        bonus({ amountCents: 90_000, month: "2026-11", parts: [parts[0]] }), // passed
      ],
      DEC,
    );
    assert.deepEqual(t, { cents: 150_000, count: 2, debtCents: 70_000, goalCents: 20_000, openCents: 60_000 });
  });
});
