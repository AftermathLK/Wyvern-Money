import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isISODate } from "@/lib/dates";
import { entryAmountCents, entryDateProblem } from "@/lib/finance/entry-input";
import {
  entryMovesBalance,
  isManualEntry,
  isSameEntry,
  planBalanceShift,
  type SnapshotRef,
} from "@/lib/finance/manual-entries";

const snap = (date: string, source: string): SnapshotRef => ({ date, source });

describe("isSameEntry", () => {
  const saved = { accountId: "a", date: "2026-05-10", amountCents: -725, payee: "Example Cafe", notes: null, categoryId: "food" };
  test("the same form sent again, with the category picked or left to the rules", () => {
    assert.ok(isSameEntry(saved, { ...saved }));
    assert.ok(isSameEntry(saved, { ...saved, categoryId: null }));
  });
  test("anything changed after the first try is another entry", () => {
    for (const change of [{ accountId: "b" }, { date: "2026-05-09" }, { amountCents: 725 }, { payee: "Example Bar" }, { notes: "tip" }, { categoryId: "fun" }]) {
      assert.ok(!isSameEntry(saved, { ...saved, ...change }), JSON.stringify(change));
    }
  });
});

describe("planBalanceShift", () => {
  test("no balances yet: only the current balance moves", () => {
    assert.deepEqual(planBalanceShift([], "2026-05-10"), { dates: [], current: true, countedOn: null });
  });

  test("an account opened today, then today's lunch: the opening balance and the current one move", () => {
    const s = [snap("2026-05-10", "manual")];
    assert.deepEqual(planBalanceShift(s, "2026-05-10"), { dates: ["2026-05-10"], current: true, countedOn: null });
  });

  test("nightly copies from the entry's day on move with it", () => {
    const s = [
      snap("2026-05-01", "manual"),
      snap("2026-05-02", "cron"),
      snap("2026-05-03", "cron"),
      snap("2026-05-04", "cron"),
      snap("2026-05-05", "cron"),
    ];
    assert.deepEqual(planBalanceShift(s, "2026-05-03"), { dates: ["2026-05-03", "2026-05-04", "2026-05-05"], current: true, countedOn: null });
  });

  test("a balance recorded after the entry's day already counts it", () => {
    const s = [
      snap("2026-05-01", "manual"),
      snap("2026-05-02", "cron"),
      snap("2026-05-03", "cron"),
      snap("2026-05-04", "manual"),
      snap("2026-05-05", "cron"),
    ];
    assert.deepEqual(planBalanceShift(s, "2026-05-02"), { dates: ["2026-05-02", "2026-05-03"], current: false, countedOn: "2026-05-04" });
  });

  test("before the account's first balance: nothing moves (the opening balance counts it)", () => {
    const s = [snap("2026-05-10", "manual"), snap("2026-05-11", "cron")];
    assert.deepEqual(planBalanceShift(s, "2026-05-08"), { dates: [], current: false, countedOn: "2026-05-10" });
  });

  test("a hand-recorded balance the day before stays; one on the day moves", () => {
    const s = [snap("2026-05-01", "manual"), snap("2026-05-02", "manual"), snap("2026-05-03", "cron")];
    assert.deepEqual(planBalanceShift(s, "2026-05-02"), { dates: ["2026-05-02", "2026-05-03"], current: true, countedOn: null });
  });

  test("imported and statement balances are exact: on the day they stay, later they count it", () => {
    const s = [snap("2026-05-02", "statement"), snap("2026-05-03", "cron"), snap("2026-05-06", "import"), snap("2026-05-07", "cron")];
    assert.deepEqual(planBalanceShift(s, "2026-05-02"), { dates: ["2026-05-03"], current: false, countedOn: "2026-05-06" });
  });

  test("an estimate counts it too; derived days are ignored; seed and sync are copies", () => {
    const s = [snap("2026-05-02", "derived"), snap("2026-05-03", "seed"), snap("2026-05-04", "sync"), snap("2026-05-05", "estimate")];
    assert.deepEqual(planBalanceShift(s, "2026-05-01"), { dates: ["2026-05-03", "2026-05-04"], current: false, countedOn: "2026-05-05" });
  });

  test("moves a balance typed that day with a new entry: it was typed before it", () => {
    const opened = [snap("2026-05-10", "manual"), snap("2026-05-11", "cron")];
    assert.deepEqual(planBalanceShift(opened, "2026-05-10"), { dates: ["2026-05-10", "2026-05-11"], current: true, countedOn: null });
  });

  test("order of the input doesn't matter", () => {
    const s = [snap("2026-05-05", "cron"), snap("2026-05-04", "manual"), snap("2026-05-03", "cron")];
    assert.deepEqual(planBalanceShift(s, "2026-05-03"), { dates: ["2026-05-03"], current: false, countedOn: "2026-05-04" });
  });
});

describe("which accounts an entry moves", () => {
  test("manual cash and card accounts move; synced ones and valued ones don't", () => {
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "cash" }), true);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "checking" }), true);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "savings" }), true);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "credit_card" }), true);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "investment" }), false);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "loan" }), false);
    assert.equal(entryMovesBalance({ provider: "manual", accountClass: "real_estate" }), false);
    assert.equal(entryMovesBalance({ provider: "simplefin", accountClass: "checking" }), false);
    assert.equal(entryMovesBalance({ provider: "plaid", accountClass: "cash" }), false);
  });

  test("hand entries are recognized by their id", () => {
    assert.equal(isManualEntry("manual:5b1d0c2e-0000-4000-8000-000000000000"), true);
    assert.equal(isManualEntry("csv:abc"), false);
    assert.equal(isManualEntry("merge:x:manual:y"), false);
    assert.equal(isManualEntry("txn_123"), false);
  });
});

describe("entry amount and date", () => {
  test("typed amounts become signed cents by direction", () => {
    assert.equal(entryAmountCents("12.50", "out"), -1250);
    assert.equal(entryAmountCents("$1,200", "in"), 120000);
    assert.equal(entryAmountCents("-7", "out"), -700);
    assert.equal(entryAmountCents("-7", "in"), 700);
    assert.equal(entryAmountCents(".52", "out"), -52);
    assert.equal(entryAmountCents("0", "out"), null);
    assert.equal(entryAmountCents("abc", "in"), null);
    assert.equal(entryAmountCents("1.234", "in"), null);
    assert.equal(entryAmountCents("12 apples", "in"), null);
    assert.equal(entryAmountCents("1,234.5", "out"), -123450);
    assert.equal(entryAmountCents("  20 ", "out"), -2000);
  });

  test("dates: real days, not in the future, not decades back", () => {
    assert.equal(entryDateProblem("2026-05-10", "2026-05-10"), null);
    assert.equal(entryDateProblem("2024-02-29", "2026-05-10"), null);
    assert.equal(entryDateProblem("2026-05-11", "2026-05-10"), "The date can't be in the future.");
    assert.equal(entryDateProblem("2026-02-30", "2026-05-10"), "Enter a date.");
    assert.equal(entryDateProblem("2025-02-29", "2026-05-10"), "Enter a date.");
    assert.equal(entryDateProblem("", "2026-05-10"), "Enter a date.");
    assert.equal(entryDateProblem("1999-01-01", "2026-05-10"), "That date is too far back.");
  });

  test("isISODate refuses days that don't exist", () => {
    assert.equal(isISODate("2026-02-28"), true);
    assert.equal(isISODate("2028-02-29"), true);
    assert.equal(isISODate("2026-02-29"), false);
    assert.equal(isISODate("2026-04-31"), false);
    assert.equal(isISODate("2026-4-1"), false);
  });
});
