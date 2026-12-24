import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sameVersion, shownVersionSchema, versionShown } from "@/lib/finance/row-version";

describe("row versions", () => {
  test("unchanged since it was read and since it was shown", () => {
    assert.equal(sameVersion(3, 3, 3), true);
    assert.equal(sameVersion(3, 3, null), true);
    assert.equal(sameVersion(3, 3), true);
  });
  test("changed after the server read it, or after the person opened it", () => {
    assert.equal(sameVersion(4, 3, 3), false);
    assert.equal(sameVersion(4, 4, 3), false);
  });
  test("what a dialog may send", () => {
    assert.equal(shownVersionSchema.parse(undefined), undefined);
    assert.equal(shownVersionSchema.parse(7), 7);
    assert.throws(() => shownVersionSchema.parse(0));
    assert.throws(() => shownVersionSchema.parse(1.5));
  });

  test("sends the newest version only while the row says what the form began with", () => {
    const says = (r: { cents: number }) => r.cents;
    const began = { version: 3, cents: -100, receipts: 0 };
    assert.equal(versionShown(began, { ...began, version: 5, receipts: 1 }, says), 5);
    assert.equal(versionShown(began, { ...began, version: 5, cents: -140 }, says), 3, "refused: the amount changed behind the form");
  });
});
