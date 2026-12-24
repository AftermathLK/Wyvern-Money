import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  alertAmountCents,
  alertDescription,
  cardAccountProblem,
  claimKeepsRow,
  confirmableAlert,
  emailExternalId,
  isEmailAlertRow,
  pickDuplicate,
  statementBalanceCents,
  statementDay,
} from "./plan";

describe("email alert plan", () => {
  test("a statement notice's balance goes on its closing day", () => {
    const none = { closings: [], closingDay: null };
    const latest = { date: "2026-03-18" };
    assert.equal(statementDay({ date: "2026-03-16", closingDate: "2026-03-16" }, { closings: ["2026-03-15"], closingDay: 15 }), "2026-03-16", "printed");
    assert.equal(statementDay(latest, none), "2026-03-18");
    assert.equal(statementDay({ date: null }, { closings: [], closingDay: 17 }), null);
    // The statement itself is here already: its own date.
    assert.equal(statementDay(latest, { closings: ["2026-04-17", "2026-03-16", "2026-02-17"], closingDay: 17 }), "2026-03-16");
    // Else its usual day, when that lies just before.
    assert.equal(statementDay(latest, { closings: ["2026-02-17", "2026-01-17"], closingDay: 17 }), "2026-03-17");
    assert.equal(statementDay(latest, { closings: [], closingDay: 18 }), "2026-03-18");
    // It closed a day early this month, or the day is wrong: a month back isn't it.
    assert.equal(statementDay(latest, { closings: ["2026-02-19"], closingDay: 19 }), "2026-03-18");
    assert.equal(statementDay(latest, { closings: [], closingDay: 5 }), "2026-03-18");
    assert.equal(statementDay({ date: "2026-03-02" }, { closings: [], closingDay: 31 }), "2026-02-28");
  });

  test("amounts follow the stored sign convention", () => {
    assert.equal(alertAmountCents({ kind: "purchase", amountCents: 4210 }), -4210);
    assert.equal(alertAmountCents({ kind: "payment", amountCents: 12345 }), 12345);
    assert.equal(alertAmountCents({ kind: "credit", amountCents: 1999 }), 1999);
    assert.equal(alertAmountCents({ kind: "statement", amountCents: 100 }), null);
    assert.equal(alertAmountCents({ kind: "purchase", amountCents: null }), null);
    assert.equal(alertAmountCents({ kind: "purchase", amountCents: 0 }), null);
  });

  test("descriptions, ids and statement balances", () => {
    assert.equal(alertDescription({ kind: "payment", merchant: null }, "Synchrony"), "Synchrony payment received");
    assert.equal(alertDescription({ kind: "purchase", merchant: "Example Hardware" }, "Synchrony"), "Example Hardware");
    assert.equal(alertDescription({ kind: "credit", merchant: null }, "Synchrony"), "Synchrony credit");
    const id = emailExternalId("a".repeat(64));
    assert.equal(id, `email:${"a".repeat(40)}`);
    assert.equal(isEmailAlertRow(id), true);
    assert.equal(isEmailAlertRow("manual:123"), false);
    assert.equal(statementBalanceCents("credit_card", 123456), -123456);
    assert.equal(statementBalanceCents("credit_card", -1200), 1200);
    assert.equal(statementBalanceCents("checking", 5000), 5000);
  });

  test("alerts go only to manual cash and card accounts that take entries", () => {
    const card = { provider: "manual", accountClass: "credit_card" as const, isArchived: false, mergedIntoId: null };
    assert.equal(cardAccountProblem(card), null);
    assert.match(cardAccountProblem({ ...card, provider: "simplefin" })!, /synced/);
    assert.match(cardAccountProblem({ ...card, accountClass: "investment" })!, /manual/);
    assert.match(cardAccountProblem({ ...card, isArchived: true })!, /archived/);
    assert.match(cardAccountProblem({ ...card, mergedIntoId: "x" })!, /merged/);
  });

  test("a duplicate is the same amount nearby, the same day and merchant first", () => {
    const rows = [
      { id: "a", date: "2026-03-10", amountCents: -500, merchantKey: "coffee" },
      { id: "b", date: "2026-03-12", amountCents: -500, merchantKey: "bakery" },
      { id: "c", date: "2026-03-12", amountCents: -500, merchantKey: "coffee" },
      { id: "d", date: "2026-03-12", amountCents: -700, merchantKey: "coffee" },
      { id: "e", date: "2026-03-20", amountCents: -500, merchantKey: "coffee" },
    ];
    const alert = { date: "2026-03-12", amountCents: -500, merchantKey: "coffee" };
    assert.equal(pickDuplicate(alert, rows, new Set())?.id, "c");
    assert.equal(pickDuplicate(alert, rows, new Set(["c"]))?.id, "b");
    assert.equal(pickDuplicate(alert, rows, new Set(["b", "c"]))?.id, "a");
    assert.equal(pickDuplicate(alert, rows, new Set(["a", "b", "c"])), null);
    assert.equal(pickDuplicate({ ...alert, amountCents: 500 }, rows, new Set()), null);
  });

  test("a statement row confirms an alert row no statement has confirmed yet", () => {
    const tx = { accountId: "acc", externalId: "email:abc", status: "posted", importBatchId: null, amountCents: -4210, date: "2026-03-12" };
    const row = { accountId: "acc", amountCents: -4210, date: "2026-03-14" };
    assert.equal(confirmableAlert(tx, row), true);
    assert.equal(confirmableAlert(tx, { ...row, date: "2026-03-09" }), true);
    assert.equal(confirmableAlert(tx, { ...row, date: "2026-03-16" }), false);
    assert.equal(confirmableAlert(tx, { ...row, amountCents: 4210 }), false);
    assert.equal(confirmableAlert(tx, { ...row, accountId: "other" }), false);
    assert.equal(confirmableAlert({ ...tx, status: "reconciled" }, row), false);
    assert.equal(confirmableAlert({ ...tx, importBatchId: "batch" }, row), false);
    assert.equal(confirmableAlert({ ...tx, externalId: "csv:abc" }, row), false);
    assert.equal(confirmableAlert({ ...tx, externalId: "manual:abc" }, row), false);
  });
});

describe("alerts from several inboxes", () => {
  const me = { userId: "u1", bank: "synchrony", last4: "1111" };
  test("my own earlier match keeps the row: it was another purchase", () => {
    assert.equal(claimKeepsRow({ userId: "u1", bank: "synchrony", last4: "2222" }, me), true);
    assert.equal(claimKeepsRow({ userId: "u1", bank: "synchrony", last4: "1111" }, me), true);
  });
  test("another member's alert for the same card leaves it open: it may be this purchase", () => {
    assert.equal(claimKeepsRow({ userId: "u2", bank: "synchrony", last4: "1111" }, me), false);
  });
  test("another member's alert for another card keeps it", () => {
    assert.equal(claimKeepsRow({ userId: "u2", bank: "synchrony", last4: "2222" }, me), true);
    assert.equal(claimKeepsRow({ userId: "u2", bank: null, last4: null }, me), true);
  });
});
