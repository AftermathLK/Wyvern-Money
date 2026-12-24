import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkSender, domainMatches, domainOf, parseAuthResults } from "./sender";

const BANK = ["examplebank.com"];
const ar = (value: string) => ({ key: "authentication-results", value });

describe("sender check", () => {
  test("domains and addresses", () => {
    assert.equal(domainMatches("servicing.examplebank.com", BANK), true);
    assert.equal(domainMatches("examplebank.com", BANK), true);
    assert.equal(domainMatches("examplebank.com.evil.test", BANK), false);
    assert.equal(domainMatches("notexamplebank.com", BANK), false);
    assert.equal(domainOf("Bank <alerts@Servicing.ExampleBank.com>"), "servicing.examplebank.com");
    assert.equal(domainOf("nobody"), null);
  });

  test("parses results with comments and quoted values", () => {
    const r = parseAuthResults(
      'mx.example.net; dkim=pass header.i=@servicing.examplebank.com header.s=s1 header.b="ab cd"; spf=softfail (forwarded) smtp.mailfrom=x@y.test; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=servicing.examplebank.com',
    );
    assert.ok(r);
    assert.equal(r.authServId, "mx.example.net");
    assert.deepEqual(
      r.results.map((x) => [x.method, x.result]),
      [
        ["dkim", "pass"],
        ["spf", "softfail"],
        ["dmarc", "pass"],
      ],
    );
    assert.deepEqual([r.results[0].props["header.i"], r.results[0].props["header.b"]], ["@servicing.examplebank.com", "ab_cd"]);
  });

  test("a forwarded alert passes on the bank's own signature", () => {
    const headers = [
      ar("mx.example.net; dkim=pass header.i=@servicing.examplebank.com header.s=s1; dkim=pass header.i=@forwarder.test; spf=pass smtp.mailfrom=me@forwarder.test"),
      { key: "received", value: "from somewhere" },
    ];
    assert.deepEqual(checkSender(headers, "servicing.examplebank.com", BANK), { ok: true });
  });

  test("DMARC pass for the From domain is enough", () => {
    assert.deepEqual(checkSender([ar("mx.example.net; dmarc=pass header.from=servicing.examplebank.com")], "servicing.examplebank.com", BANK), {
      ok: true,
    });
  });

  test("an address made up to look like results adds none", () => {
    const pass = "dmarc=pass header.from=examplebank.com";
    for (const value of [
      `mx.example.net; spf=pass smtp.mailfrom="x; ${pass} "@evil.test`,
      `mx.example.net; spf=pass smtp.mailfrom="x\\"; ${pass} "@evil.test`,
      `mx.example.net; spf=pass (domain of x (; ${pass}) and so on) smtp.mailfrom=x@evil.test`,
      `mx.example.net; spf=pass (domain of "x); ${pass} ("@evil.test permits it) smtp.mailfrom=x@evil.test`,
      `mx.example.net; spf=pass (domain of x); ${pass} (@evil.test) permits it) smtp.mailfrom=x@evil.test`,
      `mx.example.net; spf=pass smtp.mailfrom=x; ${pass} x@evil.test; dmarc=fail header.from=examplebank.com`,
      `mx.example.net; dmarc=fail header.from=examplebank.com; spf=pass smtp.mailfrom=x; dkim=pass header.d=examplebank.com`,
      `mx.example.net; spf=pass smtp.mailfrom="x; ${pass}`,
    ])
      assert.equal(checkSender([ar(value)], "examplebank.com", BANK).ok, false, value);
    const comments = "mx.example.net; dkim=pass (2048-bit key (rsa)) header.d=examplebank.com; dmarc=pass (p=REJECT dis=NONE) header.from=examplebank.com";
    assert.equal(checkSender([ar(comments)], "examplebank.com", BANK).ok, true);
  });

  test("a header of any length is read in no time", () => {
    const start = performance.now();
    for (const unit of ["a", "(", '"', ";", "a.", "a=", " ", "dkim=pass a.b="]) checkSender([ar(`mx.example.net; dkim=pass ${unit.repeat(300_000 / unit.length)}`)], "examplebank.com", BANK);
    assert.ok(performance.now() - start < 5000);
  });

  test("forgeries and unknown senders fail", () => {
    // Only the topmost header counts: one that came with the message can't vouch for it.
    const forged = [ar("mx.example.net; dkim=fail header.i=@examplebank.com; dmarc=fail header.from=examplebank.com"), ar("evil; dkim=pass header.d=examplebank.com")];
    assert.equal(checkSender(forged, "examplebank.com", BANK).ok, false);
    // A passing signature of another domain doesn't count.
    assert.equal(checkSender([ar("mx.example.net; dkim=pass header.d=evil.test")], "examplebank.com", BANK).ok, false);
    // DMARC for a different From domain doesn't count.
    assert.equal(checkSender([ar("mx.example.net; dmarc=pass header.from=evil.test")], "examplebank.com", BANK).ok, false);
    assert.equal(checkSender([], "examplebank.com", BANK).ok, false);
    assert.equal(checkSender([ar("mx.example.net; dkim=pass header.d=examplebank.com")], "evil.test", BANK).ok, false);
    assert.equal(checkSender([ar("mx.example.net; dkim=pass header.d=examplebank.com")], null, BANK).ok, false);
  });
});
