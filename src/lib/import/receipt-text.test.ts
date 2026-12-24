import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readReceiptText } from "./receipt-text";

// Synthetic receipts, written for these tests; no real ones.
const TODAY = "2026-12-13";

describe("reading a receipt", () => {
  it("reads a post office receipt", () => {
    const r = readReceiptText(
      `UNITED STATES
POSTAL SERVICE
SPRINGFIELD MAIN
12/05/2026 10:42 AM
Product Qty Unit Price
Priority Mail 1 $10.20
Tracking #: 9505 5000 0000 0000 0000 00
Insurance 1 $3.75
Grand Total: $13.95
Credit Card Remit $13.95`,
      TODAY,
    );
    assert.deepEqual(r, { totalCents: 1_395, totalLabeled: true, date: "2026-12-05", vendor: "USPS", label: "Shipping (USPS)" });
  });

  it("reads a grading invoice's total, not its subtotal or tax", () => {
    const r = readReceiptText(
      `PSA
Professional Sports Authenticator
Invoice 1234567
Order Date: Nov 3, 2026
Value Bulk Service 10 @ $24.99 $249.90
Return Shipping (USPS) $18.00
Subtotal $267.90
Sales Tax $0.00
Total $267.90`,
      TODAY,
    );
    assert.equal(r.totalCents, 26_790);
    assert.equal(r.totalLabeled, true);
    assert.equal(r.date, "2026-11-03");
    assert.equal(r.vendor, "PSA", "named before the shipper");
    assert.equal(r.label, "Grading (PSA)");
  });

  it("allows for OCR's misread letters and a total on the next line", () => {
    const r = readReceiptText(
      `JOE'S CARD SHOP
12-01-26
SUBT0TAL 20.00
TAX 1.50
T0TAL
S21.50`,
      TODAY,
    );
    assert.equal(r.totalCents, 2_150);
    assert.equal(r.totalLabeled, true);
    assert.equal(r.date, "2026-12-01");
    assert.equal(r.vendor, "JOE'S CARD SHOP");
    assert.equal(r.label, null);
  });

  it("guesses the largest amount when nothing says total", () => {
    const r = readReceiptText(`Card sleeves 4.99\nTop loaders 12 .50\nDec 2, 2026`, TODAY);
    assert.equal(r.totalCents, 1_250);
    assert.equal(r.totalLabeled, false);
    assert.equal(r.date, "2026-12-02");
  });

  it("skips savings, item counts, dates and times", () => {
    const r = readReceiptText(
      `eBay
Total items 3
You saved $2.00
Total savings $2.00
Sold on 2026-11-30 14:05
Order total $45.10
Valid through 01/01/2030`,
      TODAY,
    );
    assert.equal(r.totalCents, 4_510);
    assert.equal(r.date, "2026-11-30", "the future date is skipped");
    assert.equal(r.label, "Fees (eBay)");
  });

  it("reads thousands and day-first month names", () => {
    const r = readReceiptText(`Coin dealer\n3 Dec 2026\nAmount paid $1,234.56`, TODAY);
    assert.equal(r.totalCents, 123_456);
    assert.equal(r.date, "2026-12-03");
  });

  it("gives nothing for a receipt it can't read", () => {
    assert.deepEqual(readReceiptText("", TODAY), { totalCents: null, totalLabeled: false, date: null, vendor: null, label: null });
  });
});
