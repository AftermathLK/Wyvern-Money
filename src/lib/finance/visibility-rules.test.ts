import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { categoryNameVisible, recurringCategoryProblem, recurringScope } from "@/lib/finance/visibility-rules";

const me = "user-me";
const other = "user-other";

describe("whose category names a viewer reads", () => {
  test("family names always, a personal one only by its owner", () => {
    assert.equal(categoryNameVisible({ scope: "family", ownerUserId: null }, { userId: me }), true);
    assert.equal(categoryNameVisible({ scope: "personal", ownerUserId: me }, { userId: me }), true);
    assert.equal(categoryNameVisible({ scope: "personal", ownerUserId: other }, { userId: me }), false);
  });

  test("a shared-only AI token reads no personal names, its person's own included", () => {
    assert.equal(categoryNameVisible({ scope: "personal", ownerUserId: me }, { userId: me, sharedOnly: true }), false);
    assert.equal(categoryNameVisible({ scope: "family", ownerUserId: null }, { userId: me, sharedOnly: true }), true);
  });
});

describe("a recurring item's scope", () => {
  test("an update keeps the scope it was made with", () => {
    assert.deepEqual(recurringScope("personal", "family", "shared"), { scope: "family" });
    assert.deepEqual(recurringScope("family", "personal", "shared"), { scope: "personal" });
    assert.deepEqual(recurringScope("family", "personal", null), { scope: "personal" });
  });

  test("a family item can't move to a personal account; a new one there is personal", () => {
    assert.deepEqual(recurringScope("family", "family", "personal"), { error: "A family item can't be paid from a personal account." });
    assert.deepEqual(recurringScope("family", undefined, "personal"), { scope: "personal" });
    assert.deepEqual(recurringScope("family", undefined, "shared"), { scope: "family" });
  });

  test("categories: another's personal one is unknown, a family item takes family ones only", () => {
    assert.equal(recurringCategoryProblem("personal", { scope: "personal", ownerUserId: other }, me), "Unknown category.");
    assert.equal(recurringCategoryProblem("family", { scope: "personal", ownerUserId: me }, me), "A family item needs a family category.");
    assert.equal(recurringCategoryProblem("personal", { scope: "personal", ownerUserId: me }, me), null);
    assert.equal(recurringCategoryProblem("family", { scope: "family", ownerUserId: null }, me), null);
  });
});
