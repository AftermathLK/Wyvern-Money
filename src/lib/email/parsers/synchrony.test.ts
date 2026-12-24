import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { htmlToText, normalizeText } from "../text";
import { parserForDomain } from "./index";
import { synchronyParser } from "./synchrony";
import type { AlertEmail, ParseResult } from "./types";

// Synthetic emails shaped like Synchrony's templates: every name, figure and date is made up.

const email = (subject: string, body: { html?: string; text?: string }, over: Partial<AlertEmail> = {}): AlertEmail => ({
  fromAddress: "alerts@servicing.synchrony.com",
  fromDomain: "servicing.synchrony.com",
  subject,
  text: normalizeText(body.text ?? ""),
  htmlText: body.html ? htmlToText(body.html) : "",
  sentOn: "2026-03-15",
  ...over,
});

const row = (label: string, value: string) => `<tr><td>${label}</td><td>${value}</td></tr>`;

function alertOf(r: ParseResult) {
  assert.equal(r.status, "alert", r.status === "alert" ? "" : r.reason);
  return r.status === "alert" ? r.alert : (null as never);
}

describe("Synchrony alerts", () => {
  test("is chosen by sender domain", () => {
    assert.equal(parserForDomain("servicing.synchrony.com"), synchronyParser);
    assert.equal(parserForDomain("mail.synchronybank.com"), synchronyParser);
    assert.equal(parserForDomain("synchrony.com.example.test"), null);
  });

  test("payment processed", () => {
    const html = `<p>Hi Pat,</p><p>We received your payment. Thank you!</p><table>
      ${row("Account ending in:", "0000")}${row("Payment Amount:", "$1,123.45")}${row("Processed Date:", "03/14/2026")}</table>`;
    const r = synchronyParser.parse(email("Your Example Store® Card payment has processed", { html, text: "View this email in your browser." }));
    assert.equal(r.status === "alert" && r.template, "synchrony.payment");
    assert.deepEqual(alertOf(r), {
      kind: "payment",
      last4: "0000",
      cardName: "Example Store Card",
      amountCents: 112345,
      date: "2026-03-14",
      merchant: null,
      balanceCents: null,
      minimumDueCents: null,
      dueDate: null,
    });
  });

  test("payment from a plain-text body with a spelled-out date", () => {
    const text = "Your payment was processed.\nAmount Paid: $50.00\nPayment Date: March 9, 2026\nCard ending in 1234";
    const a = alertOf(synchronyParser.parse(email("Your Example Card payment was processed", { text })));
    assert.equal(a.amountCents, 5000);
    assert.equal(a.date, "2026-03-09");
    assert.equal(a.last4, "1234");
  });

  test("a payment notice that doesn't add up is unreadable, not guessed", () => {
    const far = `<table>${row("Account ending in:", "0000")}${row("Payment Amount:", "$10.00")}${row("Processed Date:", "01/02/2026")}</table>`;
    assert.equal(synchronyParser.parse(email("Your Example Card payment has processed", { html: far })).status, "unreadable");
    const zero = `<table>${row("Account ending in:", "0000")}${row("Payment Amount:", "$0.00")}${row("Processed Date:", "03/14/2026")}</table>`;
    assert.equal(synchronyParser.parse(email("Your Example Card payment has processed", { html: zero })).status, "unreadable");
    const noCard = `<table>${row("Payment Amount:", "$10.00")}${row("Processed Date:", "03/14/2026")}</table>`;
    const r = synchronyParser.parse(email("Your Example Card payment has processed", { html: noCard }));
    assert.equal(r.status, "unreadable");
    assert.equal(r.status === "unreadable" && r.template, "synchrony.payment");
  });

  test("statement ready", () => {
    const html = `<p>Your statement is ready.</p><table>${row("Account ending in", "0000")}
      ${row("Your Balance:", "$1,234.56")}${row("Minimum Payment Due:", "$35.00")}${row("Payment Due Date:", "04/10/2026")}</table>`;
    const a = alertOf(synchronyParser.parse(email("Your Example Store Card monthly statement is ready to view online", { html })));
    assert.equal(a.kind, "statement");
    assert.equal(a.cardName, "Example Store Card");
    assert.equal(a.balanceCents, 123456);
    assert.equal(a.minimumDueCents, 3500);
    assert.equal(a.dueDate, "2026-04-10");
    assert.equal(a.date, "2026-03-15");
    assert.equal(a.amountCents, null);
  });

  test("a statement notice is dated by its statement, not by when it was sent", () => {
    const read = (rows: string, sentOn = "2026-03-20") => {
      const html = `<table>${row("Account ending in", "0000")}${row("Your Balance:", "$500.00")}${rows}</table>`;
      const a = alertOf(synchronyParser.parse(email("Your Example Card monthly statement is ready to view online", { html }, { sentOn })));
      return [a.date, a.closingDate];
    };
    const due = row("Payment Due Date:", "04/10/2026");
    // Due at least 23 days after closing: it closed on March 18 at the latest.
    assert.deepEqual(read(due), ["2026-03-18", null]);
    assert.deepEqual(read(due, "2026-03-18"), ["2026-03-18", null]);
    assert.deepEqual(read(due, "2026-03-17"), ["2026-03-17", null], "never after the email");
    assert.deepEqual(read(""), ["2026-03-20", null]);
    // A printed closing date wins, unless it can't be this statement's.
    assert.deepEqual(read(due + row("Statement Closing Date:", "03/16/2026")), ["2026-03-16", "2026-03-16"]);
    assert.deepEqual(read(due + row("Next Closing Date:", "04/16/2026")), ["2026-03-18", null]);
    assert.deepEqual(read(due + row("Statement Date:", "01/16/2026")), ["2026-03-18", null]);
  });

  test("a credit balance reads as negative; an odd due date is dropped", () => {
    const html = `<table>${row("Account ending in", "0000")}${row("New Balance:", "$12.00 CR")}${row("Payment Due Date:", "12/10/2027")}</table>`;
    const a = alertOf(synchronyParser.parse(email("Statement for your Example Card is now available online", { html })));
    assert.equal(a.balanceCents, -1200);
    assert.equal(a.dueDate, null);
    assert.equal(a.cardName, "Example Card");
  });

  test("the minus after the dollar sign also means a credit", () => {
    const text = "Account ending in 0000\nNew Balance: $-12.00";
    const parsed = synchronyParser.parse(email("Statement for your Example Card is now available online", { text }));
    assert.equal(alertOf(parsed).balanceCents, -1200);
  });
  test("purchase and credit alerts", () => {
    const text = "A purchase of $42.10 was made at Example Hardware on 03/14/2026.\nCard ending in 0000";
    const p = alertOf(synchronyParser.parse(email("Purchase alert for your Example Card", { text })));
    assert.deepEqual([p.kind, p.amountCents, p.merchant, p.date, p.last4], ["purchase", 4210, "Example Hardware", "2026-03-14", "0000"]);

    const html = `<table>${row("Account ending in:", "0000")}${row("Credit Amount:", "$19.99")}${row("Merchant:", "Example Store #12")}${row("Credit Date:", "03/12/2026")}</table>`;
    const c = alertOf(synchronyParser.parse(email("A credit posted to your Example Card", { html })));
    assert.deepEqual([c.kind, c.amountCents, c.merchant, c.date], ["credit", 1999, "Example Store #12", "2026-03-12"]);
  });

  const purchase = (sentence: string) => email("Transaction alert", { text: `${sentence}\nCard ending in 0000` });

  test("a declined charge is never recorded", () => {
    const figures = `<table>${row("Account ending in:", "0000")}${row("Transaction Amount:", "$42.10")}${row("Merchant:", "Example Hardware")}</table>`;
    for (const subject of [
      "Your purchase was declined",
      "Declined transaction alert",
      "We couldn't approve your purchase",
      "Your transaction could not be processed",
      "Your purchase was not approved",
      "A transaction didn’t go through",
      "Your refund request was denied",
    ]) {
      const r = synchronyParser.parse(email(subject, { html: figures }));
      assert.deepEqual(r, { status: "ignored", template: null, reason: "Declined: no money moved." }, subject);
    }
    for (const sentence of [
      "A purchase of $42.10 at Example Hardware on 03/14/2026 was declined.",
      "A purchase of $42.10 at Example Hardware\nwas declined.",
      "On May 4 a purchase of $42.10 at Example.com was declined.",
      "We declined a purchase of $42.10 at Example Hardware.",
      "We've blocked a transaction of $42.10 at Example Hardware.",
      "A transaction of $42.10 at Example Hardware wasn't approved.",
      "A charge of $42.10 at Example Hardware could not be completed.",
      "We were unable to process your recent transaction of $42.10 at Example Hardware.",
      "Transaction declined\nAmount: $42.10\nMerchant: Example Hardware",
      "Amount: $42.10\nMerchant: Example Hardware\nStatus: Declined",
      "Declined Amount: $42.10\nMerchant: Example Hardware",
    ]) {
      const r = synchronyParser.parse(purchase(sentence));
      assert.equal(r.status, "ignored", sentence);
      assert.equal(r.status === "ignored" && r.reason, "Declined: no money moved.", sentence);
    }
  });

  test("a charge the bank asks about is not recorded", () => {
    const text = "A purchase of $900.00 at Example Hardware on 03/14/2026.\nCard ending in 0000";
    for (const subject of [
      "Did you make this purchase?",
      "Suspicious charge on your Example Card",
      "Unusual transaction activity",
      "Please confirm a recent transaction",
      "Was this you? A purchase needs your attention",
      "Potentially fraudulent transaction",
    ]) {
      assert.equal(synchronyParser.parse(email(subject, { text })).status, "ignored", subject);
    }
    // Under an ordinary subject the person is told, so a real purchase doesn't go missing quietly.
    for (const extra of ["Did you or someone you know make this purchase?", "Reply YES if this was you.", "We noticed some unusual activity on your card."]) {
      assert.equal(synchronyParser.parse(purchase(`A purchase of $900.00 at Example Hardware on 03/14/2026.\n${extra}`)).status, "unreadable", extra);
    }
    for (const subject of ["Your transaction was cancelled", "We received your dispute of a charge"]) {
      assert.equal(synchronyParser.parse(email(subject, { text })).status, "unreadable", subject);
    }
  });

  test("advice at the foot of an ordinary alert doesn't stop it", () => {
    for (const foot of [
      "Didn't make this purchase? Call us right away.",
      "Didn't authorize this purchase? Call us right away.",
      "Don't recognize this transaction? Call the number on your card.",
      "If your card was declined, please call us.",
      "If you notice\nthat a purchase was declined, call us.",
      "Please report any charge that was not authorized by you.",
      "Report suspicious activity or fraud at the number on your card.",
      "You get this email because you signed up for purchase and declined transaction alerts.",
      "We cannot process requests sent to this address.",
    ]) {
      const a = alertOf(synchronyParser.parse(purchase(`A purchase of $42.10 was made at Example Hardware on 03/14/2026.\n${foot}`)));
      assert.deepEqual([a.kind, a.amountCents, a.merchant, a.date], ["purchase", 4210, "Example Hardware", "2026-03-14"], foot);
    }
    const confirmation = email("Purchase confirmation", { text: "A purchase of $42.10 was made at Example Hardware.\nCard ending in 0000" });
    assert.equal(alertOf(synchronyParser.parse(confirmation)).amountCents, 4210);
  });

  test("a dot or comma in a store's name doesn't cut it, or lose the date", () => {
    for (const [said, merchant, date] of [
      ["Example.com on 03/12/2026.", "Example.com", "2026-03-12"],
      ["St. Example Books on March 12, 2026.", "St. Example Books", "2026-03-12"],
      ["Example Goods, Inc. on 03/12/2026.", "Example Goods, Inc", "2026-03-12"],
      ["Example Co. on 03/12/2026", "Example Co", "2026-03-12"],
      ["Example.com. Thank you for shopping on 03/12/2026.", "Example.com", "2026-03-15"],
      ["Example Hardware, thank you.", "Example Hardware", "2026-03-15"],
      ["Example Hardware", "Example Hardware", "2026-03-15"],
    ]) {
      const a = alertOf(synchronyParser.parse(purchase(`A purchase of $42.10 was made at ${said}`)));
      assert.deepEqual([a.merchant, a.date], [merchant, date], said);
    }
  });

  test("reminders, scheduled payments and marketing are left alone", () => {
    const html = `<table>${row("Account ending in:", "0000")}${row("Payment Amount:", "$10.00")}</table>`;
    for (const subject of [
      "Your automatic payment will process soon",
      "You Scheduled a Payment.",
      "Your payment due date has been updated",
      "Reminder: your payment is due soon",
      "Earn 5% back this weekend",
    ]) {
      assert.equal(synchronyParser.parse(email(subject, { html })).status, "ignored", subject);
    }
    const promo = email("Your Example Card payment has processed", { html }, { fromDomain: "emails.synchrony.com" });
    assert.deepEqual(synchronyParser.parse(promo), { status: "ignored", template: null, reason: "Marketing." });
  });
});
