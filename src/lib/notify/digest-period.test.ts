import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { duePeriod, lastDigestChance } from "./digest-period";

// 2026-03-16 is a Monday.
describe("duePeriod", () => {
  it("is yesterday every day, last week on Mondays and last month on the 1st", () => {
    assert.deepEqual(duePeriod("daily", "2026-03-18", "2026-03-17"), { key: "daily:2026-03-18", label: "Yesterday", from: "2026-03-17", to: "2026-03-17" });
    const week = { key: "weekly:2026-03-16", label: "Last week", from: "2026-03-09", to: "2026-03-15" };
    assert.deepEqual(duePeriod("weekly", "2026-03-16", "2026-03-15"), week);
    assert.deepEqual(duePeriod("weekly", "2026-03-16", null), week);
    assert.deepEqual(duePeriod("monthly", "2026-03-01", "2026-02-28"), { key: "monthly:2026-02", label: "February", from: "2026-02-01", to: "2026-02-28" });
  });
  it("comes late when the server was off on its day, for that same week or month", () => {
    assert.equal(duePeriod("weekly", "2026-03-18", "2026-03-15")?.key, "weekly:2026-03-16");
    assert.equal(duePeriod("weekly", "2026-03-22", "2026-02-20")?.key, "weekly:2026-03-16", "only the last one after a long time");
    assert.equal(duePeriod("monthly", "2026-03-10", "2026-02-27")?.key, "monthly:2026-02");
  });
  it("doesn't come when its day had its chance, or for someone new", () => {
    assert.equal(duePeriod("weekly", "2026-03-17", "2026-03-16"), null);
    assert.equal(duePeriod("weekly", "2026-03-22", "2026-03-21"), null);
    assert.equal(duePeriod("monthly", "2026-03-02", "2026-03-01"), null);
    assert.equal(duePeriod("weekly", "2026-03-17", null), null);
    assert.equal(duePeriod("monthly", "2026-03-17", null), null);
  });
  it("a digest that failed all day has another try the next day", () => {
    assert.equal(lastDigestChance({ date: "2026-03-16", left: ["digest"] }), "2026-03-15");
    assert.equal(lastDigestChance({ date: "2026-03-16", left: ["bill reminders"] }), "2026-03-16");
    assert.equal(lastDigestChance("2026-03-16"), "2026-03-16");
    assert.equal(lastDigestChance(undefined), null);
  });
});
