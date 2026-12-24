import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openBackup, sealBackup } from "./backup/format";
import { decryptString } from "./crypto";

// Both made by the app under its first name, with synthetic passphrases: changing a name in `legacy-names.ts` fails here.
const OLD_VALUE = "v1:CccHJRHmwAJone_J:RB5TWdEfPwQPZFC1_kwl3A:G9gsejL1G0kDaRWRsvQ";
const OLD_BACKUP =
  "RE1CQUNLVVAAAACFeyJ2IjoyLCJjcmVhdGVkQXQiOiIyMDI2LTEyLTIzVDAwOjU1OjEzLjMwMFoiLCJrZGYiOnsiTiI6MTMxMDcyLCJyIjo4LCJwIjoxfSwic2FsdCI6Ii1zMG5Vb3FaNVVocmUyLTFTLVlIZ1EiLCJpdiI6InYzU012TE9leG9EeGJqQ0QifVr9G0hN77TBoyuiH0l27UKJf9VRCrMUHEUanwxIhbGMemTPBz9dalkUC7TE27o5xDto";

describe("data written under the app's first name", () => {
  it("a stored secret still decrypts with a passphrase key", () => {
    process.env.APP_ENCRYPTION_KEY = "synthetic passphrase for a test, never a real key";
    assert.equal(decryptString(OLD_VALUE, "test:aad"), "still readable");
  });
  it("a backup file still opens, and a new one starts the same way", async () => {
    const old = Buffer.from(OLD_BACKUP, "base64");
    assert.equal((await openBackup(old, "synthetic test passphrase")).plaintext.toString(), "still readable");
    const now = await sealBackup(Buffer.from("x"), "synthetic test passphrase");
    assert.deepEqual(now.subarray(0, 8), old.subarray(0, 8));
  });
});
