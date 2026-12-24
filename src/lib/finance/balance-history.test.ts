import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveDailyBalances } from "@/lib/finance/balance-history";

// The database side (rebuildDerivedBalances: anchors, idempotent rebuilds, investments and merged sources
// skipped) is exercised against PostgreSQL when a step changes it; this covers the arithmetic.

const anchors = [{ date: "2026-01-10", cents: 1000 }];
const daily = [
  { date: "2026-01-10", cents: -100 },
  { date: "2026-01-08", cents: 50 },
  { date: "2026-01-05", cents: -20 },
];

test("walks back from an anchor to the day before the first transaction", () => {
  assert.deepEqual(deriveDailyBalances(anchors, daily), [
    { date: "2026-01-09", cents: 1100 },
    { date: "2026-01-08", cents: 1100 },
    { date: "2026-01-07", cents: 1050 },
    { date: "2026-01-06", cents: 1050 },
    { date: "2026-01-05", cents: 1050 },
    { date: "2026-01-04", cents: 1070 },
  ]);
});

test("anchors are never derived and each one resets the walk", () => {
  const two = deriveDailyBalances([...anchors, { date: "2026-01-06", cents: 999 }], daily);
  assert.ok(!two.some((r) => r.date === "2026-01-06" || r.date === "2026-01-10"));
  assert.equal(two.find((r) => r.date === "2026-01-07")?.cents, 1050, "after a mid anchor: from the next anchor");
  assert.equal(two.find((r) => r.date === "2026-01-04")?.cents, 1019, "before it: from the mid anchor (an error stays local)");
});

test("nothing to derive without an anchor or transactions; capped at maxDays", () => {
  assert.deepEqual(deriveDailyBalances([], daily), []);
  assert.deepEqual(deriveDailyBalances(anchors, []), []);
  assert.equal(deriveDailyBalances(anchors, daily, 3).length, 3);
});

test("cards: before a purchase you owed less, before a payment you owed more", () => {
  const card = deriveDailyBalances([{ date: "2026-09-04", cents: -200000 }], [
    { date: "2026-09-03", cents: -2500 },
    { date: "2026-09-02", cents: 450000 },
  ]);
  assert.equal(card.find((r) => r.date === "2026-09-02")?.cents, -200000 + 2500);
  assert.equal(card.find((r) => r.date === "2026-09-01")?.cents, -200000 + 2500 - 450000);
});
