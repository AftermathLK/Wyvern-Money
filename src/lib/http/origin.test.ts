import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { linkOrigin, originMatches } from "@/lib/http/origin";

const h = (host: string | null, forwardedHost: string | null = null, forwardedProto: string | null = null) => ({ host, forwardedHost, forwardedProto });

describe("the address in a link made now", () => {
  const APP = "https://money.example.test/";
  test("the one the person is using", () => {
    assert.equal(linkOrigin(h("192.0.2.10:3030"), APP), "http://192.0.2.10:3030");
    assert.equal(linkOrigin(h("app:3000", "money.example.test:8443, app:3000", "https, http"), APP), "https://money.example.test:8443");
    assert.equal(linkOrigin(h("Money.example.test"), APP), "https://money.example.test", "the app's own address keeps its scheme when nobody says");
    assert.equal(linkOrigin(h("[fd00::5]:3030"), APP), "http://[fd00::5]:3030");
  });
  test("the app's own when the headers name anything but a host over http or https", () => {
    for (const bad of [h(null), h("evil.example/x"), h("a@evil.example"), h("evil.example?x"), h("evil.example#"), h("a b"), h("ok:99999"), h("ok", "evil.example\\x"), h("ok", null, "javascript"), h("ok", null, "https://evil.example/?")]) {
      assert.equal(linkOrigin(bad, APP), "https://money.example.test", JSON.stringify(bad));
    }
  });
});

describe("a request from this server's own pages", () => {
  test("the host the browser used, lowercase, default ports dropped", () => {
    assert.equal(originMatches("http://192.0.2.10:3030", h("192.0.2.10:3030")), true);
    assert.equal(originMatches("https://money.example.test", h("Money.Example.TEST")), true);
    assert.equal(originMatches("https://money.example.test", h("money.example.test:443")), true);
    assert.equal(originMatches("http://money.example.test", h("money.example.test:80")), true);
    assert.equal(originMatches("https://money.example.test/settings/data", h("money.example.test")), true);
  });

  test("behind a proxy: the first forwarded host, and an https page with or without the proxy saying so", () => {
    assert.equal(originMatches("https://money.example.test:8443", h("app:3000", "money.example.test:8443, app:3000", "https")), true);
    // Tailscale Serve and similar end TLS and may not send x-forwarded-proto: Next fills in "http".
    assert.equal(originMatches("https://money.example.test:8443", h("money.example.test:8443", null, "http")), true);
    assert.equal(originMatches("https://money.example.test", h("app:3000", "money.example.test", "https, http")), true);
  });

  test("another host, port or a plain-http page posting into an https request is refused", () => {
    assert.equal(originMatches("https://evil.example", h("money.example.test")), false);
    assert.equal(originMatches("https://money.example.test:8443", h("money.example.test")), false);
    assert.equal(originMatches("http://money.example.test", h("money.example.test", null, "https")), false);
    assert.equal(originMatches("http://money.example.test", h("app:3000", "money.example.test", "HTTPS")), false);
    assert.equal(originMatches("https://money.example.test", h("evil.example", "evil.example, money.example.test")), false);
  });

  test("nothing to compare, or not a web origin", () => {
    assert.equal(originMatches(null, h("money.example.test")), false);
    assert.equal(originMatches("null", h("money.example.test")), false);
    assert.equal(originMatches("not a url", h("money.example.test")), false);
    assert.equal(originMatches("file:///x", h("money.example.test")), false);
    assert.equal(originMatches("https://money.example.test", h(null)), false);
    assert.equal(originMatches("https://money.example.test", h("money.example.test/x")), false);
    assert.equal(originMatches("https://money.example.test", h("user@money.example.test")), false);
  });
});
