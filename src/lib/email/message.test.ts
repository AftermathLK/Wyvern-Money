import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decodeEmail } from "./message";
import { synchronyParser } from "./parsers/synchrony";
import { checkSender } from "./sender";

// A synthetic forwarded alert: names, figures and addresses are made up.
const RAW = [
  "Authentication-Results: mx.example.net; dkim=pass header.i=@servicing.synchrony.com header.s=s1; spf=fail smtp.mailfrom=me@forwarder.test; dmarc=pass (p=REJECT) header.from=servicing.synchrony.com",
  "Received: from relay.example.net by mx.example.net",
  "Authentication-Results: relay.example.net; dkim=pass header.d=evil.test",
  "From: Synchrony Bank <alerts@servicing.synchrony.com>",
  "To: alerts-inbox@example.test",
  "Subject: =?UTF-8?Q?Your_Example_Store=C2=AE_Card_payment_has_processed?=",
  "Message-ID: <payment-0001@servicing.example.test>",
  "Date: Sun, 15 Mar 2026 03:30:00 +0000",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="part"',
  "",
  "--part",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "View this email in your browser.",
  "--part",
  "Content-Type: text/html; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "<p>Hi Pat,</p><table><tr><td>Account ending in:</td><td>0000</td></tr><tr><td>Payme=",
  "nt Amount:</td><td>&#36;123.45</td></tr><tr><td>Processed Date:</td><td>03/14/2026</td></tr></table>",
  "--part--",
  "",
].join("\r\n");

const opts = { userId: "user-a", receivedAt: new Date("2026-03-15T03:31:00Z"), timeZone: "America/Chicago" };

describe("decodeEmail", () => {
  test("decodes headers, both bodies and the local send day", async () => {
    const d = await decodeEmail(RAW, opts);
    assert.equal(d.alert.fromAddress, "alerts@servicing.synchrony.com");
    assert.equal(d.alert.fromDomain, "servicing.synchrony.com");
    assert.equal(d.alert.subject, "Your Example Store® Card payment has processed");
    assert.equal(d.read().text, "View this email in your browser.");
    assert.match(d.read().htmlText, /^Payment Amount: \| \$123\.45$/m);
    // 03:30 UTC on the 15th is the evening of the 14th in Chicago.
    assert.equal(d.alert.sentOn, "2026-03-14");
    assert.equal(d.sentAt.toISOString(), "2026-03-15T03:30:00.000Z");
    assert.equal(d.headers[0].key, "authentication-results");
  });

  test("passes the sender check and reads as a payment", async () => {
    const d = await decodeEmail(RAW, opts);
    assert.deepEqual(checkSender(d.headers, d.alert.fromDomain, synchronyParser.domains), { ok: true });
    const r = synchronyParser.parse(d.read());
    assert.equal(r.status, "alert");
    if (r.status === "alert") assert.deepEqual([r.alert.kind, r.alert.amountCents, r.alert.date, r.alert.last4], ["payment", 12345, "2026-03-14", "0000"]);
  });

  test("the same email keys the same for one person, differently for another", async () => {
    const a = await decodeEmail(RAW, opts);
    const again = await decodeEmail(RAW.replace("Received: from relay", "Received: from other-relay"), opts);
    const other = await decodeEmail(RAW, { ...opts, userId: "user-b" });
    assert.equal(a.messageKey, again.messageKey);
    assert.notEqual(a.messageKey, other.messageKey);
    assert.match(a.messageKey, /^[0-9a-f]{64}$/);
  });

  test("without a Message-ID or Date, the whole email keys it and arrival dates it", async () => {
    const bare = RAW.replace(/^Message-ID: .*\r\n/m, "").replace(/^Date: .*\r\n/m, "");
    const d = await decodeEmail(bare, opts);
    const d2 = await decodeEmail(bare.replace("&#36;123.45", "&#36;123.46"), opts);
    assert.notEqual(d.messageKey, d2.messageKey);
    assert.equal(d.sentAt.toISOString(), opts.receivedAt.toISOString());
  });
});
