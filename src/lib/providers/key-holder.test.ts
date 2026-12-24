import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickKeyHolder } from "./key-holder";
import { snaptradeAdapter } from "./snaptrade";

describe("whose brokerages a personal key opens", () => {
  it("is the person named with the key, whoever saved it or connected first", () => {
    assert.equal(pickKeyHolder({ named: "a", savedBy: "b", connected: ["c"] }), "a");
  });

  it("for a key saved before that was asked: who saved it, if they use it; else who connected first; else who saved it", () => {
    assert.equal(pickKeyHolder({ named: null, savedBy: "b", connected: ["a", "b"] }), "b");
    assert.equal(pickKeyHolder({ named: null, savedBy: "b", connected: ["a", "c"] }), "a");
    assert.equal(pickKeyHolder({ named: null, savedBy: "b", connected: [] }), "b");
    assert.equal(pickKeyHolder({ named: null, savedBy: null, connected: [] }), null);
  });

  it("matters only without a registered SnapTrade user of one's own", () => {
    const opens = snaptradeAdapter.opensHoldersAccounts!;
    assert.equal(opens({}), true);
    assert.equal(opens({ userId: "u" }), true);
    assert.equal(opens({ userId: "u", userSecret: "s" }), false);
  });
});
