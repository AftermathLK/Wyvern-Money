import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { integrityExitCode, LEDGER_CHECK_IDS, type HouseholdIntegrity } from "@/lib/books/ledger-integrity";

const report = (checks: HouseholdIntegrity["checks"]): HouseholdIntegrity => ({ householdId: "h", name: "Test", today: "2026-03-10", checks });

describe("ledger integrity outcome", () => {
  test("a failing rule fails the run; warnings don't", () => {
    const ok = { id: "split-sum", label: "", severity: "fail" as const, count: 0, sample: [] };
    const warn = { id: "future-dated", label: "", severity: "warn" as const, count: 3, sample: ["a"] };
    const fail = { ...ok, count: 1, sample: ["b"] };
    assert.equal(integrityExitCode([report([ok, warn])]), 0);
    assert.equal(integrityExitCode([report([ok]), report([fail])]), 1);
    assert.equal(integrityExitCode([]), 0);
  });
  test("check ids are unique", () => {
    assert.equal(new Set(LEDGER_CHECK_IDS).size, LEDGER_CHECK_IDS.length);
    assert.ok(LEDGER_CHECK_IDS.includes("split-sum") && LEDGER_CHECK_IDS.includes("imported-twice"));
  });
});
