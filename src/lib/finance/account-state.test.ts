import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { inactiveReason } from "@/lib/finance/account-state";

describe("accounts that take new writes", () => {
  test("active, archived, merged", () => {
    assert.equal(inactiveReason({ isArchived: false, mergedIntoId: null }), null);
    assert.equal(inactiveReason({ isArchived: true, mergedIntoId: null }), "archived");
    assert.equal(inactiveReason({ isArchived: false, mergedIntoId: "kept" }), "merged");
    assert.equal(inactiveReason({ isArchived: true, mergedIntoId: "kept" }), "merged");
  });
});
