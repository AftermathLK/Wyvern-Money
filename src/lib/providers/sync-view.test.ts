import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SyncSummary } from "./sync-engine";
import { logForOthers, summaryView } from "./sync-view";

const summary = (o: Partial<SyncSummary> = {}): SyncSummary => ({
  status: "partial",
  message: "Synced 3 accounts: 4 new, 1 updated.",
  accounts: 3,
  added: 4,
  updated: 1,
  removed: 2,
  holdings: 5,
  transfersDetected: 6,
  warnings: ["Holdings for My Secret IRA: timed out", "Another one"],
  ...o,
});
/** No figure and none of the provider's words anywhere in what is sent. */
const tellsNothing = (v: unknown) => assert.doesNotMatch(JSON.stringify(v), /[1-9]|Secret|timed out|Another/);

describe("summaryView", () => {
  it("gives the person who linked it everything", () => {
    const v = summaryView(summary());
    assert.deepEqual(v.counts, { accounts: 3, added: 4, updated: 1, removed: 2, transfersDetected: 6 });
    assert.equal(v.warnings.length, 2);
    assert.match(v.message, /4 new/);
  });

  it("tells another member only how it went", () => {
    for (const status of ["success", "partial", "error"] as const) {
      const v = summaryView(summary({ status, message: "My Secret IRA: HTTP 500" }), false);
      assert.equal(v.status, status);
      assert.equal(v.counts, null);
      tellsNothing(v);
    }
    tellsNothing(summaryView(summary({ status: "skipped", errorCode: "rate_limit", message: "24 of 24 used by My Secret IRA" }), false));
  });

  it("says so when it is already running, whoever asks", () => {
    const v = summaryView(summary({ status: "skipped", message: "A sync is already running for this connection.", warnings: [] }), false);
    assert.equal(v.message, "A sync is already running for this connection.");
  });
});

describe("logForOthers", () => {
  it("keeps when and how it went, nothing about its accounts", () => {
    const at = new Date(0);
    const v = logForOthers(
      { id: "x", trigger: "scheduled", status: "error", startedAt: at, durationMs: 4321, counts: { added: 4, updated: 1, removed: 2 }, warnings: ["My Secret IRA"], error: "My Secret IRA: refused" },
      "Alex",
    );
    assert.deepEqual([v.id, v.trigger, v.status, v.startedAt, v.durationMs, v.counts], ["x", "scheduled", "error", at, null, null]);
    tellsNothing([v.warnings, v.error]);
    assert.match(v.error!, /Alex can see why/);
  });
});
