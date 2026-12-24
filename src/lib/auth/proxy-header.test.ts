import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { identityHeaderProblem, proxyIdentityEmail } from "@/lib/auth/proxy-header";

describe("trusted proxy identity header", () => {
  test("the usual identity headers are allowed", () => {
    for (const h of ["remote-email", "Remote-Email", "x-forwarded-email", "X-Forwarded-User", "x-authentik-email"]) {
      assert.equal(identityHeaderProblem(h), null, h);
    }
  });
  test("headers that say something else, or the secret itself, are refused", () => {
    for (const h of ["x-wyvern-proxy-secret", "cookie", "Authorization", "host", "forwarded", "x-forwarded-for", "x-real-ip"]) {
      assert.match(identityHeaderProblem(h) ?? "", /doesn't say who the person is/, h);
    }
    assert.match(identityHeaderProblem("remote email") ?? "", /plain header name/);
    assert.match(identityHeaderProblem("") ?? "", /plain header name/);
  });
  test("one email only", () => {
    assert.equal(proxyIdentityEmail("  Alex@Example.TEST "), "alex@example.test");
    assert.equal(proxyIdentityEmail("a@example.test, b@example.test"), null);
    assert.equal(proxyIdentityEmail(""), null);
    assert.equal(proxyIdentityEmail(null), null);
  });
});
