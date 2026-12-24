import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { trailingAverage } from "./budget";

const used = new Map([
  ["2026-02", 30_000],
  ["2026-01", 60_000],
  ["2025-12", 90_000],
]);

describe("trailingAverage", () => {
  it("averages the three months before, a month without spending as zero", () => {
    assert.equal(trailingAverage(used, "2026-03", "2024-01-01", "2026-04"), 60_000);
    assert.equal(trailingAverage(used, "2026-04", "2024-01-01", "2026-04"), 30_000);
  });
  it("counts only months the accounts' history covers", () => {
    const one = new Map([["2026-02", 30_000]]);
    assert.equal(trailingAverage(one, "2026-03", "2026-02-01", "2026-04"), 30_000);
    const two = new Map([["2026-02", 30_000], ["2026-01", 60_000]]);
    assert.equal(trailingAverage(two, "2026-03", "2026-01-05", "2026-04"), 45_000);
  });
  it("leaves out the month the history starts in when it starts later than its first week, unless it's the only one", () => {
    const partial = new Map([["2026-02", 30_000], ["2026-01", 5_000]]);
    assert.equal(trailingAverage(partial, "2026-03", "2026-01-20", "2026-04"), 30_000);
    assert.equal(trailingAverage(new Map([["2026-02", 5_000]]), "2026-03", "2026-02-20", "2026-04"), 5_000);
  });
  it("leaves the unfinished month out for a month still to come", () => {
    // April is half over: June's average is January's to March's, as May's and April's own are.
    const months = new Map([["2026-01", 30_000], ["2026-02", 60_000], ["2026-03", 90_000], ["2026-04", 1_000]]);
    for (const month of ["2026-04", "2026-05", "2026-06"]) assert.equal(trailingAverage(months, month, "2024-01-01", "2026-04"), 60_000);
  });
  it("is zero with no month to go by", () => {
    assert.equal(trailingAverage(new Map(), "2026-03", null, "2026-04"), 0);
    assert.equal(trailingAverage(used, "2026-03", "2026-03-10", "2026-04"), 0);
    assert.equal(trailingAverage(new Map([["2026-02", -500]]), "2026-03", "2024-01-01", "2026-04"), 0);
  });
});
