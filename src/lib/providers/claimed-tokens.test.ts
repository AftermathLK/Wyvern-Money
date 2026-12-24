import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ClaimedTokens } from "./claimed-tokens";

describe("ClaimedTokens", () => {
  it("gives a token's answer again until it is saved, each person their own", async () => {
    const tokens = new ClaimedTokens();
    let asked = 0;
    const exchange = async () => `https://example.test/${++asked}`;
    assert.equal(await tokens.claim("ann", "tok", exchange), "https://example.test/1");
    assert.equal(await tokens.claim("ann", " tok ", exchange), "https://example.test/1");
    assert.equal(await tokens.claim("bo", "tok", exchange), "https://example.test/2");
    tokens.saved("ann", "tok");
    assert.equal(await tokens.claim("ann", "tok", exchange), "https://example.test/3");
  });
  it("asks again after a failed exchange", async () => {
    const tokens = new ClaimedTokens();
    await assert.rejects(tokens.claim("ann", "tok", () => Promise.reject(new Error("no answer"))));
    assert.equal(await tokens.claim("ann", "tok", async () => "ok"), "ok");
  });
  it("forgets after its time, and the oldest when full", async () => {
    let now = 0;
    const tokens = new ClaimedTokens(1000, 2, () => now);
    await tokens.claim("ann", "a", async () => "1");
    now = 1000;
    assert.equal(await tokens.claim("ann", "a", async () => "2"), "2");
    await tokens.claim("ann", "b", async () => "b");
    await tokens.claim("ann", "c", async () => "c");
    assert.equal(await tokens.claim("ann", "a", async () => "3"), "3");
  });
});
