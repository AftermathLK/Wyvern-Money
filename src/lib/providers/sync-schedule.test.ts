import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scheduledSyncDue, type ScheduledConnection } from "./sync-schedule";

const now = new Date("2026-03-20T12:23:00Z");
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const conn = (c: Partial<ScheduledConnection>): ScheduledConnection => ({ status: "active", lastSyncedAt: ago(6), lastSuccessAt: ago(6), ...c });

describe("scheduledSyncDue", () => {
  it("tries working and failing connections every time, and never one that is off", () => {
    assert.equal(scheduledSyncDue(conn({}), now), true);
    assert.equal(scheduledSyncDue(conn({ status: "error", lastSuccessAt: null }), now), true);
    assert.equal(scheduledSyncDue(conn({ status: "disabled" }), now), false);
    assert.equal(scheduledSyncDue(conn({ scheduledSyncEnabled: false }), now), false);
    assert.equal(scheduledSyncDue(conn({ status: "reauth_required", scheduledSyncEnabled: false, lastSyncedAt: ago(100) }), now), false);
  });
  it("tries one that asks for a sign-in every time for two days, then once a day", () => {
    const asks = (synced: number, success: number | null) =>
      scheduledSyncDue(conn({ status: "reauth_required", lastSyncedAt: ago(synced), lastSuccessAt: success === null ? null : ago(success) }), now);
    assert.equal(asks(6, 12), true);
    assert.equal(asks(6, 47), true);
    assert.equal(asks(6, 48), false);
    assert.equal(asks(18, 200), false);
    assert.equal(asks(24, 200), true);
    assert.equal(asks(240, 241), true, "one the app had given up on");
    assert.equal(asks(6, null), false);
    assert.equal(asks(24, null), true);
  });
  it("tries one that was never synced", () => {
    assert.equal(scheduledSyncDue(conn({ status: "reauth_required", lastSyncedAt: null, lastSuccessAt: null }), now), true);
  });
});
