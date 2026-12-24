import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import { moneyFlow, type MoneyFlow } from "./money-flow";
import { cashFlowReport, resolveRange, type MonthFlow } from "./reports";

const KINDS: Record<string, CategoryGroupKind> = {
  pay: "income",
  interest: "income",
  claw: "income",
  rent: "fixed",
  power: "fixed",
  food: "variable",
  trip: "savings",
};
const kindOf = (id: string | null) => (id ? (KINDS[id] ?? null) : null);
const labelOf = (id: string | null) => ({ key: id ?? "uncategorized", label: id ?? "Uncategorized" });
const flow = (categoryId: string | null, inflow: number, outflow: number, month = "2026-03"): MonthFlow => ({
  month,
  categoryId,
  inflow,
  outflow,
  net: inflow + outflow,
});
const cents = (m: MoneyFlow, side: "sources" | "targets") => Object.fromEntries(m[side].map((n) => [n.key, n.cents]));

// Worked on paper first.
const ordinary = [
  flow("pay", 500000, 0),
  flow("interest", 1234, 0),
  flow("claw", 0, -20000),
  flow("rent", 0, -150000),
  flow("power", 2000, -10000),
  flow("food", 1500, -60000),
  flow(null, 3000, -4500),
  flow("trip", 0, -30000),
];

describe("money flow", () => {
  it("sends income to bills, everyday, savings and what's left over", () => {
    const m = moneyFlow(ordinary, kindOf, labelOf);
    assert.deepEqual(cents(m, "sources"), { "income:pay": 500000, uncategorizedIn: 3000, "income:interest": 1234 });
    assert.deepEqual(m.sources.map((n) => n.key), ["income:pay", "uncategorizedIn", "income:interest"]);
    assert.deepEqual(m.targets.map((n) => [n.key, n.cents]), [
      ["bills", 158000],
      ["everyday", 58500],
      ["uncategorizedOut", 4500],
      ["setAside", 30000],
      ["paidBack", 20000],
      ["leftOver", 233234],
    ]);
    assert.equal(m.total, 504234);
    assert.deepEqual([m.incomeCents, m.expenseCents, m.savingsCents, m.netCents], [484234, 221000, 30000, 263234]);
  });

  it("in a month that overspent, shows what came out of savings and balances", () => {
    const m = moneyFlow([flow("pay", 100000, 0), flow("rent", 0, -150000), flow("trip", 40000, 0), flow("food", 6000, -1000)], kindOf, labelOf);
    assert.deepEqual(m.sources.map((n) => [n.key, n.cents]), [
      ["income:pay", 100000],
      ["fromSavings", 40000],
      ["refunds:everyday", 5000],
      ["fromBalances", 5000],
    ]);
    assert.deepEqual(m.targets.map((n) => [n.key, n.cents]), [["bills", 150000]]);
    assert.deepEqual([m.incomeCents, m.expenseCents, m.savingsCents, m.netCents], [100000, 145000, -40000, -45000]);
  });

  it("names the biggest income sources and pools the rest", () => {
    const many = ["a", "b", "c", "d", "e", "f"].map((id, i) => flow(id, (i + 1) * 100, 0));
    const m = moneyFlow(many, () => "income", labelOf);
    assert.deepEqual(m.sources.map((n) => [n.key, n.cents]), [
      ["income:f", 600],
      ["income:e", 500],
      ["income:d", 400],
      ["income:c", 300],
      ["income:other", 300],
    ]);
    assert.equal(moneyFlow(many.slice(0, 5), () => "income", labelOf).sources.length, 5);
  });

  it("pools another member's personal categories under their masked row", () => {
    const masked = (id: string | null) => (id === "p1" || id === "p2" ? { key: "masked:u2", label: "Jordan's personal" } : labelOf(id));
    const m = moneyFlow([flow("p1", 700, 0), flow("p2", 300, 0)], () => "income", masked);
    assert.deepEqual(m.sources.map((n) => [n.key, n.label, n.cents]), [["income:masked:u2", "Jordan's personal", 1000]]);
  });

  it("agrees with the Cash flow report, both sides equal, for many mixes", () => {
    const range = resolveRange("12m", "2026-03", "2026-03-31", null);
    const cases: MonthFlow[][] = [ordinary, [], [flow(null, 0, -1)], [flow("trip", 1, 0)], [flow("claw", 0, -5)]];
    // A spread of signs and sizes, several months.
    for (let s = 1; s <= 40; s++) {
      const r = (k: number) => ((s * 7919 + k * 104729) % 200001) - 100000;
      cases.push(
        Object.keys(KINDS)
          .concat(["none"])
          .map((id, k) => flow(id === "none" ? null : id, Math.max(0, r(k)), Math.min(0, r(k + 9)), k % 2 ? "2026-02" : "2026-03")),
      );
    }
    for (const flows of cases) {
      const m = moneyFlow(flows, kindOf, labelOf);
      const t = cashFlowReport(range, flows, kindOf).total;
      assert.deepEqual([m.incomeCents, m.expenseCents, m.savingsCents, m.netCents], [t.incomeCents, t.expenseCents, t.savingsCents, t.netCents]);
      const sum = (side: "sources" | "targets") => m[side].reduce((n, x) => n + x.cents, 0);
      assert.equal(sum("sources"), sum("targets"));
      assert.equal(sum("sources"), m.total);
      const by = (role: string, side: "sources" | "targets") => m[side].filter((n) => n.role === role).reduce((n, x) => n + x.cents, 0);
      assert.equal(by("income", "sources") - by("paidBack", "targets") + by("uncategorizedIn", "sources"), t.incomeCents);
      assert.equal(by("bills", "targets") + by("everyday", "targets") + by("uncategorizedOut", "targets") - by("refunds", "sources"), t.expenseCents);
      assert.equal(by("setAside", "targets") - by("fromSavings", "sources"), t.savingsCents);
      assert.equal(by("leftOver", "targets") - by("fromBalances", "sources"), t.netCents - t.savingsCents);
      assert.ok(m.sources.concat(m.targets).every((n) => n.cents > 0));
    }
  });
});
