import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { announce, type EarlierNotice } from "./announced";

const notice = (id: string, transactionId: string, row: EarlierNotice["row"], userId = "ann"): EarlierNotice => ({ id, userId, transactionId, row });
const posted = (date: string) => ({ status: "posted" as const, date });
const pending = (date: string) => ({ status: "pending" as const, date });

describe("announce", () => {
  it("tells everyone about a first charge", () => {
    assert.deepEqual(announce({ id: "t1", status: "posted" }, ["ann", "bo"], []), { tell: ["ann", "bo"], follow: [], sameAs: null });
  });
  it("tells of a second charge of the same amount, and which day the other was", () => {
    const earlier = [notice("n1", "t1", posted("2026-03-10"))];
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann"], earlier), { tell: ["ann"], follow: [], sameAs: "2026-03-10" });
    assert.deepEqual(announce({ id: "t2", status: "pending" }, ["ann"], earlier).tell, ["ann"]);
    const statement = [notice("n1", "t1", { status: "reconciled", date: "2026-03-10" })];
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann"], statement).tell, ["ann"]);
  });
  it("stays quiet when a pending charge posts under a new id, whether its old row is gone or still there", () => {
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann"], [notice("n1", "t1", null)]), { tell: [], follow: ["n1"], sameAs: null });
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann"], [notice("n1", "t1", pending("2026-03-10"))]), { tell: [], follow: ["n1"], sameAs: null });
  });
  it("tells of a second pending charge while the first is still pending", () => {
    assert.deepEqual(announce({ id: "t2", status: "pending" }, ["ann"], [notice("n1", "t1", pending("2026-03-10"))]), { tell: ["ann"], follow: [], sameAs: "2026-03-10" });
  });
  it("lets one notice cover one charge: the next one after the posted twin is news", () => {
    // n1 followed the pending charge to t2, so t3 is another charge.
    const earlier = [notice("n1", "t2", posted("2026-03-11"))];
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann"], earlier).tell, [], "already told");
    assert.deepEqual(announce({ id: "t3", status: "posted" }, ["ann"], earlier).tell, ["ann"]);
    // Two were told and both posted: each takes its own notice.
    const two = [notice("n1", "t1", null), notice("n2", "t2", null)];
    assert.deepEqual(announce({ id: "t3", status: "posted" }, ["ann"], two).follow, ["n1"]);
    assert.deepEqual(announce({ id: "t4", status: "posted" }, ["ann"], [notice("n1", "t3", posted("2026-03-11")), notice("n2", "t2", null)]).follow, ["n2"]);
  });
  it("decides for each person apart", () => {
    const earlier = [notice("n1", "t1", null, "ann"), notice("n2", "t0", posted("2026-03-08"), "bo")];
    assert.deepEqual(announce({ id: "t2", status: "posted" }, ["ann", "bo", "cy"], earlier), { tell: ["bo", "cy"], follow: ["n1"], sameAs: "2026-03-08" });
  });
});
