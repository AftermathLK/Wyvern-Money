import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { turnedImportBalances } from "./polarity";

describe("turnedImportBalances", () => {
  it("turns a statement's own balances and the emailed ones it replaced", () => {
    const details = {
      closing: "2026-03-20",
      statement: { accountId: "a", dates: ["2026-03-20"], opening: null, closing: { date: "2026-03-20", cents: 5_000 }, emailed: [{ date: "2026-03-20", cents: 4_900 }] },
    };
    assert.deepEqual(turnedImportBalances(details, "a", true), {
      closing: "2026-03-20",
      statement: { accountId: "a", dates: ["2026-03-20"], opening: null, closing: { date: "2026-03-20", cents: -5_000 }, emailed: [{ date: "2026-03-20", cents: -4_900 }] },
    });
    assert.equal(details.statement.closing.cents, 5_000, "the given details are left alone");
  });
  it("turns the copies a statement took the place of and what followed it", () => {
    const statement = { accountId: "a", dates: ["2026-03-20"], copies: [{ date: "2026-03-20", cents: 400, source: "cron" }], moved: { "2026-03-21": [400, 500], current: [0, 500] } };
    assert.deepEqual(turnedImportBalances({ statement }, "a", true).statement, {
      accountId: "a",
      dates: ["2026-03-20"],
      copies: [{ date: "2026-03-20", cents: -400, source: "cron" }],
      moved: { "2026-03-21": [-400, -500], current: [0, -500] },
    });
  });
  it("turns what a balance file wrote and what it replaced", () => {
    const details = { inserted: ["2026-01-01"], replaced: { "2026-01-02": [300, "cron"] }, writtenValues: { "2026-01-01": 100, "2026-01-02": 0 } };
    const out = turnedImportBalances(details, "a", true);
    assert.deepEqual(out, { inserted: ["2026-01-01"], replaced: { "2026-01-02": [-300, "cron"] }, writtenValues: { "2026-01-01": -100, "2026-01-02": 0 } });
    assert.ok(Object.is((out.writtenValues as Record<string, number>)["2026-01-02"], 0));
  });
  it("keeps when a balance was recorded, and turns a typed one and what the records didn't explain", () => {
    const details = {
      inserted: [],
      replaced: { "2026-01-02": [300, "manual", 77, 350] },
      writtenValues: { "2026-01-02": 100 },
      drift: [{ at: 78, current: [5, 77], days: { "2026-01-03": [-6, 0] } }, { at: 79, days: {} }],
    };
    assert.deepEqual(turnedImportBalances(details, "a", true), {
      inserted: [],
      replaced: { "2026-01-02": [-300, "manual", 77, -350] },
      writtenValues: { "2026-01-02": -100 },
      drift: [{ at: 78, current: [-5, 77], days: { "2026-01-03": [6, 0] } }, { at: 79, days: {} }],
    });
  });
  it("leaves another account's balances and an import without any alone", () => {
    const other = { statement: { accountId: "b", dates: [], opening: null, closing: { date: "2026-03-20", cents: 5_000 } } };
    assert.equal(turnedImportBalances(other, "a", true), other);
    const rows = { accountIds: ["a"] };
    assert.equal(turnedImportBalances(rows, "a", true), rows);
    const file = { inserted: [], writtenValues: { "2026-01-01": 100 } };
    assert.equal(turnedImportBalances(file, "a", false), file);
  });
});
