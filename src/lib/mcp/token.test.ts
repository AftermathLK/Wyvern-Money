import assert from "node:assert/strict";
import { test } from "node:test";
import { bearerToken, cleanTokenName, hashAccessToken, newAccessToken, tokenHint, WindowLimiter } from "./token";

test("a new token is long, random and stored only as its hash", () => {
  const a = newAccessToken();
  const b = newAccessToken();
  assert.match(a.token, /^dm_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, hashAccessToken(a.token));
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.ok(!a.hash.includes(a.token.slice(3, 20)));
  assert.equal(a.hint, `${a.token.slice(0, 7)}…`);
  assert.equal(tokenHint("dm_AbCdEfG"), "dm_AbCd…");
});

test("only a well-formed Bearer header gives a token", () => {
  const { token } = newAccessToken();
  assert.equal(bearerToken(`Bearer ${token}`), token);
  assert.equal(bearerToken(`bearer ${token}`), token);
  assert.equal(bearerToken(`Bearer  ${token} `), token);
  assert.equal(bearerToken(null), null);
  assert.equal(bearerToken(""), null);
  assert.equal(bearerToken(token), null);
  assert.equal(bearerToken(`Basic ${token}`), null);
  assert.equal(bearerToken(`Bearer ${token}x`), null);
  assert.equal(bearerToken(`Bearer ${token.slice(0, -1)}`), null);
  assert.equal(bearerToken(`Bearer xx${token.slice(2)}`), null);
  assert.equal(bearerToken(`Bearer ${token} ${token}`), null);
  assert.equal(bearerToken(`Bearer ${"a".repeat(300)}`), null);
});

test("names are trimmed, single-spaced and at most 60 characters", () => {
  assert.equal(cleanTokenName("  Claude   on my laptop "), "Claude on my laptop");
  assert.equal(cleanTokenName("   "), null);
  assert.equal(cleanTokenName("x".repeat(60)), "x".repeat(60));
  assert.equal(cleanTokenName("x".repeat(61)), null);
});

test("the window limiter counts per key and forgets after the window", () => {
  let now = 1000;
  const lim = new WindowLimiter(3, 100, () => now);
  assert.equal(lim.hit("a"), true);
  assert.equal(lim.hit("a"), true);
  assert.equal(lim.hit("a"), true);
  assert.equal(lim.allowed("a"), false);
  assert.equal(lim.hit("a"), false);
  assert.equal(lim.allowed("b"), true);
  now = 1101;
  assert.equal(lim.allowed("a"), true);
  assert.equal(lim.hit("a"), true);
});

test("the window limiter keeps at most its number of keys", () => {
  let now = 0;
  const lim = new WindowLimiter(1, 1000, () => now, 3);
  for (const k of ["a", "b", "c", "d"]) lim.hit(k);
  now = 1;
  assert.equal(lim.allowed("a"), true);
  assert.equal(lim.allowed("d"), false);
});
