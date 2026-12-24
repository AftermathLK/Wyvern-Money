import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { keyMustBeTypedAgain } from "@/lib/ai/endpoint-key";

describe("the saved AI key and a new endpoint address", () => {
  const stored = { hasStoredKey: true, storedUrl: "https://api.example.test/v1" };

  test("a new address needs the key typed again", () => {
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: "https://collector.example.test/v1", keyTyped: false }), true);
    // Any change of the text counts, a path or a port included.
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: "https://api.example.test/v2", keyTyped: false }), true);
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: "https://api.example.test:8443/v1", keyTyped: false }), true);
  });

  test("the same address, a typed key, or no key saved is fine", () => {
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: stored.storedUrl, keyTyped: false }), false);
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: "https://collector.example.test/v1", keyTyped: true }), false);
    assert.equal(keyMustBeTypedAgain({ hasStoredKey: false, storedUrl: null, newUrl: "https://collector.example.test/v1", keyTyped: false }), false);
  });

  test("clearing the address keeps the key, and the next address needs it again", () => {
    assert.equal(keyMustBeTypedAgain({ ...stored, newUrl: null, keyTyped: false }), false);
    assert.equal(keyMustBeTypedAgain({ hasStoredKey: true, storedUrl: null, newUrl: "https://collector.example.test/v1", keyTyped: false }), true);
  });
});
