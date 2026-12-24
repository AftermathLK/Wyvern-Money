import assert from "node:assert/strict";
import { test } from "node:test";
import { TOTP_SETUP_TRIES, TOTP_SETUP_TTL_MS, TotpSetups } from "./totp-setup";

test("a two-factor setup belongs to the session that gave the password, for 15 minutes", () => {
  let now = 0;
  const setups = new TotpSetups(() => now);
  assert.equal(setups.secretFor("ann", "s1"), null);
  setups.start("ann", "s1", "SECRET");
  assert.equal(setups.secretFor("ann", "s1"), "SECRET");
  assert.equal(setups.secretFor("ann", "s2"), null, "another browser of the same person");
  assert.equal(setups.secretFor("bo", "s1"), null);
  now = TOTP_SETUP_TTL_MS;
  assert.equal(setups.secretFor("ann", "s1"), null);
});

test("it ends after too many wrong codes, once confirmed, or when another one starts", () => {
  const setups = new TotpSetups();
  setups.start("ann", "s1", "ONE");
  for (let i = 1; i < TOTP_SETUP_TRIES; i++) assert.equal(setups.wrongCode("ann"), true);
  assert.equal(setups.secretFor("ann", "s1"), "ONE");
  assert.equal(setups.wrongCode("ann"), false);
  assert.equal(setups.secretFor("ann", "s1"), null);
  setups.start("ann", "s1", "TWO");
  setups.start("ann", "s2", "THREE");
  assert.equal(setups.secretFor("ann", "s1"), null);
  assert.equal(setups.secretFor("ann", "s2"), "THREE");
  setups.finish("ann");
  assert.equal(setups.secretFor("ann", "s2"), null);
});
