import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { accountLast4, balancesDisagree, findDuplicateGroups, type DuplicateCandidate } from "@/lib/finance/duplicates";

function card(id: string, over: Partial<DuplicateCandidate> = {}): DuplicateCandidate {
  return {
    id,
    connectionId: "c1",
    name: "Test Store Card (1234)",
    mask: null,
    institutionName: "Test Bank",
    accountClass: "credit_card",
    currency: "USD",
    currentBalanceCents: -5000,
    balanceUpdatedAt: "2026-08-24T10:00:00Z",
    notDuplicateOf: [],
    ...over,
  };
}

describe("accounts that look like one", () => {
  test("one card under three store logins, each with an old balance from another date", () => {
    const list = [
      card("a", { institutionName: "Store A", currentBalanceCents: -70000, balanceUpdatedAt: "2026-08-30T10:00:00Z" }),
      card("b", { institutionName: "Store B", currentBalanceCents: -60000, balanceUpdatedAt: "2026-08-20T10:00:00Z" }),
      card("c", { institutionName: "Store C", currentBalanceCents: -20000, balanceUpdatedAt: "2026-07-10T10:00:00Z" }),
      card("d", { name: "Store B Card (5678)", institutionName: "Store B", balanceUpdatedAt: "2026-08-20T10:00:00Z" }),
    ];
    assert.deepEqual(findDuplicateGroups(list), [["a", "b", "c"]]);
  });

  test("different balances on the same day at different banks are different cards", () => {
    const list = [
      card("a", { institutionName: "Store A", currentBalanceCents: -70000 }),
      card("b", { institutionName: "Store B", currentBalanceCents: -60000, balanceUpdatedAt: "2026-08-24T22:00:00Z" }),
    ];
    assert.deepEqual(findDuplicateGroups(list), []);
    // The same balance, the same bank, another connection or an unknown date: still a suggestion.
    assert.deepEqual(findDuplicateGroups([list[0], { ...list[1], currentBalanceCents: -70000 }]), [["a", "b"]]);
    assert.deepEqual(findDuplicateGroups([list[0], { ...list[1], institutionName: "Store A" }]), [["a", "b"]]);
    assert.deepEqual(findDuplicateGroups([list[0], { ...list[1], connectionId: "c2" }]), [["a", "b"]]);
    assert.deepEqual(findDuplicateGroups([list[0], { ...list[1], balanceUpdatedAt: null }]), [["a", "b"]]);
  });

  test("a pair the owner dismissed isn't suggested again", () => {
    assert.deepEqual(findDuplicateGroups([card("a", { notDuplicateOf: ["b"] }), card("b")]), []);
  });

  test("an asset and a debt, or other digits, are never one account", () => {
    assert.deepEqual(findDuplicateGroups([card("a"), card("b", { accountClass: "checking" })]), []);
    assert.deepEqual(findDuplicateGroups([card("a"), card("b", { name: "Test Store Card (9999)" })]), []);
  });
});

test("balances disagree only when reported within a day of each other", () => {
  const a = { currentBalanceCents: -100, balanceUpdatedAt: "2026-08-24T10:00:00Z" };
  assert.equal(balancesDisagree([a, { currentBalanceCents: -200, balanceUpdatedAt: "2026-08-25T09:00:00Z" }]), true);
  assert.equal(balancesDisagree([a, { currentBalanceCents: -200, balanceUpdatedAt: "2026-08-26T10:00:00Z" }]), false);
  assert.equal(balancesDisagree([a, { currentBalanceCents: -100, balanceUpdatedAt: "2026-08-24T10:00:00Z" }]), false);
  assert.equal(balancesDisagree([a, { currentBalanceCents: -200, balanceUpdatedAt: null }]), false);
});

test("an account's last digits: the mask, else the end of its name", () => {
  assert.equal(accountLast4("1234", "Checking"), "1234");
  assert.equal(accountLast4(null, "Test Cash Card-5678 (5678)"), "5678");
  assert.equal(accountLast4(null, "Checking"), null);
});
