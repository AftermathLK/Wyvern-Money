import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cleanName, dateToken, decodeEntities, htmlToText, labelValue, lastFour, moneyToken, normalizeText } from "./text";

describe("email text", () => {
  test("table rows become lines with their cells side by side", () => {
    const html = `<html><head><style>td{color:red}</style><title>x</title></head><body>
      <table><tr><td>Payment Amount:</td><td>&#36;1,234.56</td></tr>
      <tr><td><b>Processed Date:</b></td><td>03/14/2026</td></tr></table>
      <p>Account&nbsp;ending in: 0000</p><!-- hidden 9999 --></body></html>`;
    assert.equal(htmlToText(html), "Payment Amount: | $1,234.56\nProcessed Date: | 03/14/2026\nAccount ending in: 0000");
  });

  test("odd HTML: comments, tags that never end, a bare less-than, capitals", () => {
    assert.equal(htmlToText("a<!-- <p>b</p> -->c<BR/>d < e <STYLE>x > y</Style >f<Head\n>g"), "ac\nd < e f g");
    assert.equal(htmlToText("<!DOCTYPE html><?xml?><p>a</P>b<td>c</td><td>d</td><font size=1>e"), "a\nb c | d | e");
    assert.equal(htmlToText("a <b"), "a <b");
    assert.equal(htmlToText("x<!-- never ends <p>y</p>"), "x y");
  });

  test("an email made to be slow takes no time", () => {
    const start = performance.now();
    for (const unit of ["<", "<!--", "<!-- -->", "<head ", "<style>", "<style></style>", "</p", "<br", "\u3000", " |", "&", ">", "<a>"]) {
      const text = unit.repeat(1_000_000 / unit.length);
      htmlToText(text);
      labelValue(normalizeText(text), ["Payment Amount"]);
      lastFour(normalizeText(text));
    }
    assert.ok(performance.now() - start < 8000, `${Math.round(performance.now() - start)} ms`);
  });

  test("invisible characters, empty cells and blank lines go", () => {
    assert.equal(normalizeText("a​ b\r\n\r\n | | c | |\n \n d­ e"), "a b\nc\nd e");
    assert.equal(decodeEntities("A&amp;B &reg; &#x41; &bogus;"), "A&B ® A &bogus;");
  });

  test("a label's value: same line, next cell, or the next line", () => {
    const text = "Hi Pat,\nPayment Amount: | $12.34 | extra\nProcessed Date:\n03/14/2026\nYour Balance $99.00";
    assert.equal(labelValue(text, ["Payment Amount"]), "$12.34");
    assert.equal(labelValue(text, ["Processed Date:"]), "03/14/2026");
    assert.equal(labelValue(text, ["your balance"]), "$99.00");
    assert.equal(labelValue(text, ["Minimum Payment Due"]), null);
    // The first label that is present wins, in the order given.
    assert.equal(labelValue("Amount: $1.00\nPayment Amount: $2.00", ["Payment Amount", "Amount"]), "$2.00");
  });

  test("money, dates, last four and names", () => {
    assert.equal(moneyToken("about $1,234.56 today"), "$1,234.56");
    assert.equal(moneyToken("$12.00 CR"), "$12.00CR");
    assert.equal(moneyToken("-$5.00"), "-$5.00");
    assert.equal(moneyToken("($7.25)"), "($7.25)");
    assert.equal(moneyToken("no money"), null);
    assert.equal(dateToken("on 3/4/26"), "2026-03-04");
    assert.equal(dateToken("2026-12-01"), "2026-12-01");
    assert.equal(dateToken("March 14, 2026"), "2026-03-14");
    assert.equal(dateToken("Sept 3 2026"), "2026-09-03");
    assert.equal(dateToken("02/30/2026"), null);
    assert.equal(lastFour("Account ending in: | 0042"), "0042");
    assert.equal(lastFour("card ending in ****1234."), "1234");
    assert.equal(lastFour("no card here 1234"), null);
    assert.equal(cleanName("  Example®  Store™ Card "), "Example Store Card");
    assert.equal(cleanName(""), null);
  });
});
