import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveRange } from "./reports";
import { watchStatus } from "./watchlists";

const march = { from: "2026-03-01", to: "2026-03-31" };

describe("watchlists", () => {
  it("a ceiling: under, then over, with room left", () => {
    const s = watchStatus({ cents: 40000, direction: "under" }, 25000, march, "2026-04-02");
    assert.deepEqual([s.state, s.remainingCents, s.shareBps, s.pace], ["under", 15000, 6250, null]);
    const o = watchStatus({ cents: 40000, direction: "under" }, 41000, march, "2026-04-02");
    assert.deepEqual([o.state, o.remainingCents], ["over", -1000]);
  });

  it("an amount to reach: short, then reached exactly", () => {
    assert.equal(watchStatus({ cents: 100000, direction: "reach" }, 99999, march, "2026-04-01").state, "short");
    const r = watchStatus({ cents: 100000, direction: "reach" }, 100000, march, "2026-04-01");
    assert.deepEqual([r.state, r.remainingCents, r.shareBps], ["reached", 0, 10000]);
  });

  it("a calendar year's pace is the whole year's, cut neither to this month nor to where history starts", () => {
    for (const since of ["2020-01", "2026-02"]) {
      const { whole, to } = resolveRange("year", "2026-03", "2026-03-10", since);
      assert.deepEqual([whole, to], [{ from: "2026-01-01", to: "2026-12-31" }, "2026-03-31"]);
      // $12,000 × 69 ÷ 365 = $2,268.49
      assert.deepEqual(watchStatus({ cents: 1_200_000, direction: "under" }, 600_000, whole, "2026-03-10").pace, { expectedCents: 226_849, off: true });
    }
    assert.deepEqual(resolveRange("12m", "2026-03", "2026-03-10", "2025-12").whole, { from: "2025-04-01", to: "2026-03-31" });
  });

  it("pace while the month runs: 10 of 31 days allow 10/31 of the target", () => {
    // $400 × 10 ÷ 31 = $129.03
    const s = watchStatus({ cents: 40000, direction: "under" }, 15000, march, "2026-03-10");
    assert.deepEqual(s.pace, { expectedCents: 12903, off: true });
    assert.deepEqual(watchStatus({ cents: 40000, direction: "under" }, 12903, march, "2026-03-10").pace, { expectedCents: 12903, off: false });
    assert.deepEqual(watchStatus({ cents: 31000, direction: "reach" }, 9000, march, "2026-03-10").pace, { expectedCents: 10000, off: true });
    // The last day, or a period that's over, has no pace: the total is the answer.
    assert.equal(watchStatus({ cents: 40000, direction: "under" }, 1, march, "2026-03-31").pace, null);
    assert.equal(watchStatus({ cents: 40000, direction: "under" }, 1, march, "2026-02-28").pace, null);
  });
});
