import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actorLabel, changeLine, groupChanges, partsDiffer, type ChangeEntry, type HistoryLabels } from "./change-history";

const labels: HistoryLabels = {
  category: (id) => ({ c1: "Groceries", c2: "Dining Out", c3: "Household" })[id] ?? "a deleted category",
  account: (id) => ({ a1: "Joint Checking" })[id] ?? "another account",
  money: (c) => `$${(c / 100).toFixed(2)}`,
  day: (d) => d,
};

const entry = (over: Partial<ChangeEntry>): ChangeEntry => ({
  at: "2026-12-11T14:02:00.000Z",
  actor: "person",
  userName: "Alex",
  field: "payee",
  oldValue: null,
  newValue: null,
  held: false,
  ...over,
});

describe("change history: lines", () => {
  it("who did it", () => {
    assert.equal(actorLabel("person", "Alex"), "Alex");
    assert.equal(actorLabel("person", null), "A former member");
    assert.equal(actorLabel("import", "Jordan"), "File import by Jordan");
    assert.equal(actorLabel("sync", null), "Bank feed");
    assert.equal(actorLabel("auto", null), "Automatic matching");
  });

  it("each field in words, names from the viewer's labels", () => {
    assert.deepEqual(changeLine(entry({ field: "category", oldValue: "c1", newValue: "c2" }), labels), { what: "Category", from: "Groceries", to: "Dining Out" });
    assert.deepEqual(changeLine(entry({ field: "category", oldValue: "gone", newValue: null }), labels), {
      what: "Category",
      from: "a deleted category",
      to: "none",
    });
    assert.deepEqual(changeLine(entry({ field: "amount", oldValue: -1000, newValue: -1200 }), labels), { what: "Amount", from: "$-10.00", to: "$-12.00" });
    assert.equal(changeLine(entry({ field: "amount", oldValue: -1000, newValue: -1200, held: true }), labels).what, "Bank reported another amount");
    assert.deepEqual(changeLine(entry({ field: "account", oldValue: "a9", newValue: "a1" }), labels), { what: "Moved", from: "another account", to: "Joint Checking" });
    assert.equal(changeLine(entry({ field: "transfer", oldValue: false, newValue: true }), labels).what, "Marked as a transfer");
    assert.equal(changeLine(entry({ field: "excluded", oldValue: true, newValue: false }), labels).what, "Counted in totals again");
    assert.deepEqual(changeLine(entry({ field: "status", oldValue: "posted", newValue: "reconciled" }), labels), {
      what: "Status",
      from: "posted",
      to: "confirmed by a statement",
    });
    assert.equal(changeLine(entry({ field: "tags", oldValue: ["trip"], newValue: ["fee:late", "trip2"] }), labels).to, "added fee:late, trip2; removed trip");
    assert.equal(changeLine(entry({ field: "lock", oldValue: null, newValue: "2026-11-30" }), labels).what, "Locked in the statement closing 2026-11-30");
    assert.equal(changeLine(entry({ field: "lock", oldValue: "2026-11-30", newValue: null }), labels).what, "Unlocked from the statement closing 2026-11-30");
    assert.equal(
      changeLine(entry({ field: "parts", newValue: [{ categoryId: "c1", cents: -3000 }, { categoryId: "c3", cents: -2000 }] }), labels).to,
      "Groceries $-30.00 + Household $-20.00",
    );
    assert.equal(changeLine(entry({ field: "payee", oldValue: "AMZN MKTP", newValue: "" }), labels).to, "blank");
  });

  it("odd stored values don't throw", () => {
    assert.deepEqual(changeLine(entry({ field: "amount", oldValue: "x", newValue: 1.5 }), labels), { what: "Amount", from: null, to: null });
    assert.equal(changeLine(entry({ field: "parts", newValue: [{ cents: "x" }] }), labels).what, "Split removed");
  });
});

describe("change history: steps", () => {
  it("one step's changes group together, newest step first", () => {
    const g = groupChanges(
      [
        entry({ at: "2026-12-01T10:00:00.000Z", actor: "sync", userName: null, field: "amount", oldValue: -1000, newValue: -1200 }),
        entry({ field: "category", oldValue: "c1", newValue: "c2" }),
        entry({ field: "payee", oldValue: "A", newValue: "B" }),
      ],
      labels,
    );
    assert.equal(g.length, 2);
    assert.equal(g[0].who, "Alex");
    // Payee before category (the fields' order), whatever order they came in.
    assert.deepEqual(g[0].lines.map((l) => l.what), ["Payee", "Category"]);
    assert.equal(g[1].who, "Bank feed");
  });

  it("splitting doesn't also say the category went to none", () => {
    const g = groupChanges(
      [
        entry({ field: "category", oldValue: "c1", newValue: null }),
        entry({ field: "split", oldValue: false, newValue: true }),
        entry({ field: "parts", oldValue: [], newValue: [{ categoryId: "c1", cents: -3000 }, { categoryId: "c3", cents: -2000 }] }),
      ],
      labels,
    );
    assert.deepEqual(g[0].lines.map((l) => l.what), ["Split parts"]);
  });

  it("held changes are their own step", () => {
    const g = groupChanges([entry({ actor: "sync", userName: null, field: "amount", held: true }), entry({ actor: "sync", userName: null, field: "payee" })], labels);
    assert.equal(g.length, 2);
    assert.equal(g.filter((x) => x.held).length, 1);
  });

  it("part lists compare in order", () => {
    const a = [{ categoryId: "c1", cents: -3000 }, { categoryId: "c3", cents: -2000 }];
    assert.equal(partsDiffer(a, [...a]), false);
    assert.equal(partsDiffer(a, [a[1], a[0]]), true);
    assert.equal(partsDiffer(a, [{ categoryId: "c1", cents: -3001 }, a[1]]), true);
    assert.equal(partsDiffer([], []), false);
  });
});
