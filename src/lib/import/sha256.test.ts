import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { sha256Hex, sha256HexSync } from "./sha256";

const node = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("the fallback matches Node's SHA-256 at every padding boundary and on larger inputs", () => {
  assert.equal(sha256HexSync(new Uint8Array()), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256HexSync(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (const len of [1, 55, 56, 63, 64, 65, 119, 120, 1000, 100_003]) {
    const b = new Uint8Array(randomBytes(len));
    assert.equal(sha256HexSync(b), node(b), `length ${len}`);
  }
});

test("the async form agrees with the fallback", async () => {
  const b = new Uint8Array(randomBytes(4097));
  assert.equal(await sha256Hex(b.buffer), node(b));
});
