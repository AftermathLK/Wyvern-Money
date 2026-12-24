import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CategoryGroupKind } from "@/lib/db/schema/enums";
import {
  customReport,
  DEFAULT_CUSTOM,
  drillItems,
  encodeCustomDefinition,
  normalizeDefinition,
  parseCustomDefinition,
  reportTags,
  sumRows,
  type CustomContext,
  type CustomDefinition,
  type CustomItem,
} from "./custom-report";
import { categoryMatrix, resolveRange, type CategoryInfo, type MonthFlow } from "./reports";

// Synthetic household: family categories, one of mine, two of another member's (masked).
const CATS: Record<string, CategoryInfo & { groupKind: CategoryGroupKind }> = {
  pay: { label: "Paychecks", groupId: "g-in", groupName: "Income", groupSort: 0, sort: 0, mine: true, ownerUserId: null, groupKind: "income" },
  rent: { label: "Rent", groupId: "g-fix", groupName: "Bills", groupSort: 1, sort: 0, mine: true, ownerUserId: null, groupKind: "fixed" },
  food: { label: "Groceries", groupId: "g-var", groupName: "Everyday", groupSort: 2, sort: 0, mine: true, ownerUserId: null, groupKind: "variable" },
  fun: { label: "Fun money", groupId: "g-me", groupName: "Mine", groupSort: 3, sort: 0, mine: true, ownerUserId: "me", groupKind: "variable" },
  j1: { label: "Jordan's personal", groupId: "g-j", groupName: "Jordan", groupSort: 4, sort: 0, mine: false, ownerUserId: "u2", groupKind: "variable" },
  j2: { label: "Jordan's personal", groupId: "g-j", groupName: "Jordan", groupSort: 4, sort: 1, mine: false, ownerUserId: "u2", groupKind: "fixed" },
};
const range = resolveRange("12m", "2026-03", "2026-12-06", "2026-01");
const ctx: CustomContext = {
  kindOf: (id) => (id ? (CATS[id]?.groupKind ?? null) : null),
  category: (id) => CATS[id],
  accountName: (id) => ({ a1: "Checking", a2: "Card" })[id] ?? "?",
  months: range.months,
};
let n = 0;
const item = (date: string, accountId: string, categoryId: string | null, amountCents: number, merchant: string, tags: string[] = []): CustomItem => ({
  transactionId: `t${++n}`,
  date,
  accountId,
  categoryId,
  amountCents,
  merchantKey: merchant,
  payee: merchant.toUpperCase(),
  tags: reportTags(tags),
});
const items: CustomItem[] = [
  item("2026-01-03", "a1", "pay", 500000, "acme"),
  item("2026-01-05", "a1", "rent", -150000, "landlord"),
  item("2026-01-09", "a2", "food", -12000, "grocer", ["trip", "Kids"]),
  item("2026-01-10", "a2", "food", 2000, "grocer"), // a refund
  item("2026-01-20", "a2", "fun", -4500, "arcade", ["trip", "tax:charity"]),
  item("2026-03-02", "a2", "j1", -3000, "secret shop"),
  item("2026-03-04", "a1", "j2", -7000, "gym"),
  item("2026-03-08", "a2", null, -2500, "unknown", ["kids"]),
  item("2026-03-09", "a1", null, 1800, "venmo"),
  item("2026-03-15", "a2", "food", -8000, "grocer", ["kids"]),
];
const def = (over: Partial<CustomDefinition>): CustomDefinition => normalizeDefinition({ ...DEFAULT_CUSTOM, ...over });
const rows = (r: ReturnType<typeof customReport>) => r.rows.map((x) => [x.key, x.total, x.count]);

describe("custom report", () => {
  it("with no filters, grouped by category, is the Categories report", () => {
    const flows = new Map<string, MonthFlow>();
    for (const i of items) {
      const k = `${i.date.slice(0, 7)}|${i.categoryId}`;
      const f = flows.get(k) ?? { month: i.date.slice(0, 7), categoryId: i.categoryId, inflow: 0, outflow: 0, net: 0 };
      if (i.amountCents > 0) f.inflow += i.amountCents;
      else f.outflow += i.amountCents;
      f.net += i.amountCents;
      flows.set(k, f);
    }
    for (const view of ["spending", "income", "savings"] as const) {
      const m = categoryMatrix(range, [...flows.values()], new Map(Object.entries(CATS)), view);
      const r = customReport(def({ view }), items, ctx);
      assert.equal(r.total, m.total, view);
      const want = new Map(m.groups.flatMap((g) => g.rows.map((x) => [x.key, x.total] as const)));
      assert.deepEqual(new Map(r.rows.map((x) => [x.key, x.total])), want, view);
    }
  });

  it("works on paper: spending by category, masked rows pooled and never listed", () => {
    const r = customReport(DEFAULT_CUSTOM, items, ctx);
    assert.deepEqual(rows(r), [
      ["rent", 150000, 1],
      ["food", 18000, 3],
      ["masked:u2", 10000, 2],
      ["fun", 4500, 1],
      ["uncategorized", 2500, 1],
    ]);
    assert.equal(r.total, 185000);
    assert.equal(r.overlaps, false);
    assert.equal(drillItems(DEFAULT_CUSTOM, items, ctx, "masked:u2"), null);
    assert.deepEqual(
      drillItems(DEFAULT_CUSTOM, items, ctx, "food")!.map((x) => [x.item.date, x.amount]),
      [
        ["2026-03-15", 8000],
        ["2026-01-10", -2000],
        ["2026-01-09", 12000],
      ],
    );
  });

  it("filters: only these, all but these, uncategorized, merchants and accounts", () => {
    assert.equal(customReport(def({ accounts: { mode: "only", values: ["a1"] } }), items, ctx).total, 150000 + 7000);
    assert.equal(customReport(def({ accounts: { mode: "except", values: ["a1"] } }), items, ctx).total, 185000 - 157000);
    assert.equal(customReport(def({ categories: { mode: "only", values: ["uncategorized"] } }), items, ctx).total, 2500);
    assert.equal(customReport(def({ view: "income", categories: { mode: "only", values: ["uncategorized"] } }), items, ctx).total, 1800);
    assert.equal(customReport(def({ categories: { mode: "except", values: ["rent", "food"] } }), items, ctx).total, 17000);
    assert.equal(customReport(def({ merchants: { mode: "only", values: ["grocer", "arcade"] } }), items, ctx).total, 22500);
    assert.equal(customReport(def({ merchants: { mode: "except", values: ["landlord"] } }), items, ctx).total, 35000);
  });

  it("a line with two tags counts under both; tax: tags stay out", () => {
    const d = def({ groupBy: "tag" });
    const r = customReport(d, items, ctx);
    assert.deepEqual(rows(r), [
      ["tag:none", 158000, 4],
      ["tag:trip", 16500, 2],
      ["tag:kids", 22500, 3],
    ].sort((a, b) => (b[1] as number) - (a[1] as number)));
    assert.equal(r.total, 185000);
    assert.equal(r.overlaps, true);
    assert.equal(sumRows(r), 185000 + 12000);
    assert.ok(!r.rows.some((x) => x.key.startsWith("tag:tax")));
    assert.deepEqual(reportTags(["fee:atm", "Trip", "tax:medical", "trip"]), ["trip"]);
    assert.equal(customReport(def({ tags: { mode: "only", values: ["kids"] } }), items, ctx).total, 22500);
    assert.equal(customReport(def({ tags: { mode: "except", values: ["kids", "trip"] } }), items, ctx).total, 158000);
    assert.deepEqual(def({ tags: { mode: "only", values: ["Kids", "tax:charity", "kids"] } }).tags, { mode: "only", values: ["kids"] });
    assert.deepEqual(def({ tags: { mode: "except", values: ["tax:none"] } }).tags, { mode: "only", values: [] });
  });

  it("groups by group, merchant, account and month (every month of the range, in order)", () => {
    assert.deepEqual(rows(customReport(def({ groupBy: "group" }), items, ctx)).slice(0, 2), [
      ["group:g-fix", 150000, 1],
      ["group:g-var", 18000, 3],
    ]);
    const months = customReport(def({ groupBy: "month" }), items, ctx);
    assert.deepEqual(rows(months), [
      ["month:2026-01", 164500, 4],
      ["month:2026-02", 0, 0],
      ["month:2026-03", 20500, 4],
    ]);
    const merchants = customReport(def({ groupBy: "merchant" }), items, ctx);
    assert.deepEqual(merchants.rows[1], { key: "merchant:grocer", label: "GROCER", total: 18000, count: 3, drill: true });
    assert.deepEqual(rows(customReport(def({ groupBy: "account" }), items, ctx)), [
      ["account:a1", 157000, 2],
      ["account:a2", 28000, 6],
    ]);
  });

  it("reads its definition from the address, or falls back to the default", () => {
    const d = def({ view: "income", period: "ytd", groupBy: "merchant", accounts: { mode: "except", values: ["a2", "a1", "a2"] } });
    assert.deepEqual(parseCustomDefinition(encodeCustomDefinition(d)), { ...d, accounts: { mode: "except", values: ["a1", "a2"] } });
    assert.deepEqual(parseCustomDefinition("{bad"), DEFAULT_CUSTOM);
    assert.deepEqual(parseCustomDefinition(JSON.stringify({ ...d, view: "everything" })), DEFAULT_CUSTOM);
    assert.deepEqual(parseCustomDefinition(null), DEFAULT_CUSTOM);
    assert.equal(encodeCustomDefinition(DEFAULT_CUSTOM), "{}");
    assert.equal(encodeCustomDefinition({ ...d, scope: "family" } as CustomDefinition), encodeCustomDefinition(d));
    assert.deepEqual(parseCustomDefinition(JSON.stringify({ ...d, tags: { mode: "only", values: new Array(101).fill("x") } })), DEFAULT_CUSTOM);
  });
});
