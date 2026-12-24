import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { groupLines, type PdfTextItem } from "@/lib/import/pdf-text";
import { parseStatement, type PdfLine } from "@/lib/import/statement";

/**
 * Statement layouts built from "cells" given as [x, text] pairs, one array per printed line, the way the
 * PDF text layer delivers them (x2 = x + 5pt per character). Synthetic only: real statements stay out of
 * the repository.
 */
function lines(spec: [number, string][][]): PdfLine[] {
  const items: PdfTextItem[] = [];
  spec.forEach((row, i) => row.forEach(([x, str]) => items.push({ str, x, w: str.length * 5, y: 100 + i * 12, h: 9 })));
  return groupLines([items]);
}

describe("bank statements", () => {
  test("signed amounts with a running balance, across a year end", () => {
    const s = parseStatement(
      lines([
        [[20, "Statement Period: 12/15/2025 through 01/14/2026"]],
        [[20, "Account number: 000123456789"]],
        [[20, "Beginning Balance"], [400, "$1,000.00"]],
        [[20, "Date"], [80, "Description"], [300, "Amount"], [400, "Balance"]],
        [[20, "12/20"], [80, "PAYROLL ACME INC"], [300, "2,500.00"], [400, "3,500.00"]],
        [[20, "12/28"], [80, "RENT PAYMENT"], [300, "-1,800.00"], [400, "1,700.00"]],
        [[20, "01/03"], [80, "GROCERY STORE #12"], [300, "-123.45"], [400, "1,576.55"]],
        [[20, "Ending Balance"], [400, "1,576.55"]],
      ]),
    );
    assert.equal(s.kind, "bank");
    assert.equal(s.last4, "6789", "last four from a full account number");
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
    assert.deepEqual([s.periodStart, s.periodEnd], ["2025-12-15", "2026-01-14"]);
    assert.deepEqual([s.openingCents, s.closingCents], [100000, 157655]);
    assert.deepEqual(s.rows.map((r) => r.date), ["2025-12-20", "2025-12-28", "2026-01-03"], "year inferred across the new year");
    assert.deepEqual(s.rows.map((r) => r.amountCents), [250000, -180000, -12345]);
  });

  test("all-positive amounts signed by Deposits / Withdrawals headings", () => {
    const s = parseStatement(
      lines([
        [[20, "Statement period 03/01/2026 - 03/31/2026"]],
        [[20, "Previous balance"], [400, "500.00"]],
        [[20, "Deposits and Additions"]],
        [[20, "03/05"], [80, "DIRECT DEP EMPLOYER"], [400, "1,000.00"]],
        [[20, "Withdrawals"]],
        [[20, "03/07"], [80, "ATM WITHDRAWAL MAIN ST"], [400, "200.00"]],
        [[20, "03/09"], [80, "CHECK 1043"], [400, "50.25"]],
        [[20, "New balance"], [400, "1,249.75"]],
      ]),
    );
    assert.ok(s.reconciled, `adds up (${s.differenceCents}, ${s.signRule})`);
    assert.equal(s.signRule, "sections");
    assert.deepEqual(s.rows.map((r) => r.amountCents), [100000, -20000, -5025]);
  });

  test("separate Withdrawals and Deposits columns", () => {
    const s = parseStatement(
      lines([
        [[20, "Statement Period 04/01/2026 to 04/30/2026"]],
        [[20, "Opening Balance"], [450, "100.00"]],
        [[20, "Date"], [80, "Description"], [300, "Withdrawals"], [380, "Deposits"], [450, "Balance"]],
        [[20, "04/02"], [80, "TRANSFER FROM SAVINGS"], [380, "400.00"], [450, "500.00"]],
        [[20, "04/03"], [80, "ELECTRIC CO"], [300, "75.10"], [450, "424.90"]],
        [[20, "Closing Balance"], [450, "424.90"]],
      ]),
    );
    assert.ok(s.reconciled, `adds up (${s.differenceCents}, ${s.signRule})`);
    assert.deepEqual(s.rows.map((r) => r.amountCents), [40000, -7510]);
  });

  test("a statement that doesn't add up reports the difference, not a warning", () => {
    const s = parseStatement(
      lines([
        [[20, "Statement Period 05/01/2026 - 05/31/2026"]],
        [[20, "Beginning Balance"], [400, "100.00"]],
        [[20, "05/02"], [80, "COFFEE"], [400, "-5.00"]],
        [[20, "Ending Balance"], [400, "90.00"]],
      ]),
    );
    assert.equal(s.reconciled, false);
    assert.equal(s.differenceCents, -500);
    assert.deepEqual(s.warnings, []);
  });

  test("lines that only look like rows are skipped", () => {
    const s = parseStatement(
      lines([
        [[20, "Statement Period 06/01/2026 - 06/30/2026"]],
        [[20, "10/01/26"], [80, "4x on flights"], [300, "0"]],
        [[20, "06/05"], [80, "1,234.56"], [200, "06/06"], [300, "2,000.00"]],
        [[20, "06/07"], [80, "Beginning balance"], [300, "2,000.00"]],
        [[20, "06/08"], [80, "CR UNION DIVIDEND"], [300, "1.23"], [340, "CR"]],
      ]),
    );
    assert.equal(s.rows.length, 1, "only the real row");
    assert.equal(s.rows[0].amountCents, 123, "CR is money in");
  });
});

describe("a February 29 without a year", () => {
  const row = (date: string, what: string, amount: string): [number, string][] => [[50, date], [120, what], [400, amount]];
  const dates = (s: ReturnType<typeof parseStatement>) => s.rows.map((r) => r.date);
  test("no year anywhere: the last leap year, for the rows around it too", () => {
    assert.deepEqual(dates(parseStatement(lines([row("02/28", "Test shop", "10.00"), row("02/29", "Test cafe", "5.00")]), "", "2026-06-01")), ["2024-02-28", "2024-02-29"]);
    assert.deepEqual(dates(parseStatement(lines([row("02/28", "Test shop", "10.00")]), "", "2026-06-01")), ["2026-02-28"]);
  });
  test("a file named by the day it was downloaded, years later", () => {
    assert.deepEqual(dates(parseStatement(lines([row("02/29", "Test cafe", "5.00")]), "statement-20260601.pdf", "2026-06-01")), ["2024-02-29"]);
  });
  test("a leap year's own statement is as before", () => {
    const s = parseStatement(lines([[[50, "02/10/2024 - 03/09/2024"]], row("02/29", "Test cafe", "5.00")]), "", "2026-06-01");
    assert.deepEqual(dates(s), ["2024-02-29"]);
  });
});

describe("card statements", () => {
  test("amounts under a dollar without a leading zero (.25 purchase, -.10 credit)", () => {
    const s = parseStatement(
      lines([
        [[20, "Opening/Closing Date 03/01/26 - 03/31/26"]],
        [[20, "Account Number: XXXX XXXX XXXX 9012"]],
        [[20, "Previous Balance"], [400, "$100.00"]],
        [[20, "Payment, Credits"], [400, "-$50.10"]],
        [[20, "Purchases"], [400, "+$20.25"]],
        [[20, "New Balance"], [400, "$70.15"]],
        [[20, "Minimum Payment Due"], [400, "$40.00"]],
        [[20, "03/02"], [80, "TESTSTORE.COM 000000000000 800-555-0100 OH"], [400, ".25"]],
        [[20, "03/05"], [80, "GROCERY STORE"], [400, "20.00"]],
        [[20, "03/09"], [80, "Payment Thank You-Mobile"], [400, "-50.00"]],
        [[20, "03/19"], [80, "Offer:Test Fuel"], [400, "-.10"]],
      ]),
    );
    assert.equal(s.kind, "card");
    assert.equal(s.last4, "9012");
    assert.equal(s.rows.length, 4, "sub-dollar rows are read");
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
    assert.deepEqual(s.rows.map((r) => r.amountCents), [-25, -2000, 5000, 10], "purchases out, payments and credits in");
  });

  test("a credit's minus printed apart from its amount (some store cards)", () => {
    const s = parseStatement(
      lines([
        [[20, "Account number ending in 4321"]],
        [[20, "Previous Balance"], [244, "$40.00"]],
        [[20, "Payments"], [236, "-"], [244, "$40.00"]],
        [[20, "Other Credits"], [236, "-"], [244, "$25.00"]],
        [[20, "New Balance"], [244, "$90.00"]],
        [[20, "Minimum Payment Due"], [400, "$29.00"]],
        [[20, "Statement Closing Date"], [226, "11/20/2026"]],
        [[20, "10/30"], [80, "TEST STORE, SPRINGFIELD, OH"], [400, "*0100000000000000"], [520, "$"], [550, "25.00"], [576, "-"]],
        [[20, "10/30"], [80, "TESTSTORE.COM, 800-TEST"], [400, "*01AAA01-80000000"], [520, "$"], [550, "25.00"]],
        [[20, "11/10"], [80, "TESTSTORE.COM, 800-TEST"], [400, "*01AAA01-80000001"], [520, "$"], [550, "90.00"]],
        [[20, "11/12"], [80, "AUTOPAY PAYMENT"], [400, "P000000000000"], [520, "$"], [550, "40.00"], [576, "-"]],
        [[20, "TOTAL FEES FOR THIS PERIOD"], [520, "$"], [550, "0.00"]],
      ]),
    );
    assert.equal(s.kind, "card");
    assert.equal(s.last4, "4321", "“Account number ending in”");
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
    assert.deepEqual(s.rows.map((r) => r.amountCents), [2500, -2500, -9000, 4000], "the return and the payment are money in");
  });

  test("a minus printed apart before its amount, and a box beside the rows", () => {
    const s = parseStatement(
      lines([
        [[63, "Account number ending in: 4321"]],
        [[63, "Billing Period: 08/21/25-09/20/25"]],
        [[70, "Minimum payment due:"], [320, "$41.00"]],
        [[391, "Previous balance"], [543, "$150.00"]],
        [[391, "Payments"], [540, "-"], [543, "$150.00"]],
        [[391, "Credits"], [540, "-"], [543, "$10.25"]],
        [[391, "Purchases"], [538, "+$90.25"]],
        [[391, "New balance"], [543, "$80.00"]],
        [[63, "date"], [109, "date"], [143, "Description"], [359, "Amount"]],
        [[63, "Payments, Credits and Adjustments"]],
        [[109, "09/15"], [143, "AUTOPAY 000000000000000RAUTOPAY"], [351, "-"], [359, "$150.00"], [418, "Congratulations!"]],
        [[63, "09/02"], [109, "09/02"], [143, "TEST STORE SPRINGFIELD OH"], [351, "-"], [359, "$"], [366, "10.25"]],
        [[63, "Standard Purchases"], [418, "Your Highest Eligible Spend"]],
        [[63, "09/01"], [109, "09/01"], [143, "TEST GROCERY - 12 SPRINGFIELD OH"], [359, "$75.25"], [418, "Category This Billing Cycle:"]],
        [[63, "09/14"], [109, "09/15"], [143, "TESTSTORE.COM 800-555-0100 OH"], [359, "$15.00"], [418, "Cash back"], [553, "$4.50"]],
        [[63, "09/19"], [109, "SERVICE FEE SEP 25-OCT 25"], [359, "$0.00"], [418, "Earned This Billing Cycle:"]],
      ]),
    );
    assert.equal(s.kind, "card");
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
    assert.deepEqual(
      s.rows.map((r) => [r.date, r.description, r.amountCents]),
      [
        ["2025-09-15", "AUTOPAY 000000000000000RAUTOPAY", 15000],
        ["2025-09-02", "TEST STORE SPRINGFIELD OH", 1025],
        ["2025-09-01", "TEST GROCERY - 12 SPRINGFIELD OH", -7525],
        ["2025-09-14", "TESTSTORE.COM 800-555-0100 OH", -1500],
      ],
      "credits in, purchases out, no text or amounts from the box, and no $0.00 row",
    );
  });

  test("a card paid past zero: a minus apart from a balance", () => {
    const s = parseStatement(
      lines([
        [[20, "Billing Period: 04/21/26-05/20/26"]],
        [[20, "Minimum payment due:"], [400, "$0.00"]],
        [[20, "Previous balance"], [400, "$20.00"]],
        [[20, "New balance"], [392, "-"], [400, "$5.00"]],
        [[20, "05/15"], [80, "ONLINE PAYMENT, THANK YOU"], [392, "-"], [400, "$25.00"]],
      ]),
    );
    assert.deepEqual([s.openingCents, s.closingCents], [2000, -500]);
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
  });

  test("the period from a closing date and the days in the cycle (some store cards)", () => {
    const statement = (days: string) =>
      parseStatement(
        lines([
          [[40, "Previous Balance"], [249, "$0.00"]],
          [[292, "New Balance"], [530, "$25.00"]],
          [[40, "Minimum Payment Due"], [249, "$25.00"]],
          [[40, "Statement Closing Date"], [226, "10/31/2026"]],
          [[40, "Next Statement Closing Date"], [226, "11/30/2026"]],
          [[40, "Days in Billing Cycle"], [262, days]],
          [[40, "10/12"], [90, "TEST STORE SPRINGFIELD OH"], [400, "$25.00"]],
        ]),
      );
    const s = statement("31");
    assert.deepEqual([s.periodStart, s.periodEnd], ["2026-10-01", "2026-10-31"], "so the opening balance is September 30th's");
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
    assert.deepEqual([statement("-").periodStart, statement("-").periodEnd], [null, "2026-10-31"]);
  });

  test("a dash inside a description isn't a minus", () => {
    const s = parseStatement(
      lines([
        [[20, "Billing Period: 04/21/26-05/20/26"]],
        [[20, "Minimum payment due:"], [400, "$40.00"]],
        [[20, "Previous balance"], [400, "$0.00"]],
        [[20, "New balance"], [400, "$25.00"]],
        [[20, "05/15"], [336, "TEST STORE -"], [400, "$25.00"]],
      ]),
    );
    assert.deepEqual(s.rows.map((r) => r.amountCents), [-2500]);
    assert.ok(s.reconciled, `adds up (${s.differenceCents})`);
  });

  test("a card statement off by $1.00 keeps its printed balances (for 'record anyway')", () => {
    const s = parseStatement(
      lines([
        [[20, "Opening/Closing Date 10/27/26 - 11/26/26"]],
        [[20, "Account Number: XXXX XXXX XXXX 9999"]],
        [[20, "Minimum Payment Due"], [400, "$40.00"]],
        [[20, "Previous Balance"], [400, "$500.00"]],
        [[20, "New Balance"], [400, "$621.00"]],
        [[20, "11/02"], [80, "TEST GROCERY STORE"], [400, "80.00"]],
        [[20, "11/09"], [80, "TEST GAS STATION"], [400, "45.00"]],
        [[20, "11/15"], [80, "Payment Thank You"], [400, "-50.00"]],
        [[20, "11/20"], [80, "TEST BOOKSHOP"], [400, "45.00"]],
      ]),
      "test.pdf",
      "2026-12-05",
    );
    assert.equal(s.kind, "card");
    assert.equal(s.reconciled, false);
    assert.equal(s.differenceCents, 100);
    assert.deepEqual([s.openingCents, s.closingCents], [50000, 62100]);
    assert.deepEqual([s.periodStart, s.periodEnd], ["2026-10-27", "2026-11-26"]);
    assert.equal(s.rows.length, 4);
  });
});
