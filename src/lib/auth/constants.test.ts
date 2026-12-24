import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isSafeRedirect } from "@/lib/auth/constants";

describe("where sign-in may send someone", () => {
  test("paths of this app", () => {
    for (const p of ["/", "/overview", "/transactions?account=abc&month=2026-03", "/settings#security", "/import?back=//x", "/a/../overview"]) assert.equal(isSafeRedirect(p), true, p);
  });

  test("never another site, a scheme, or control characters a browser would drop", () => {
    for (const p of [
      null,
      undefined,
      "",
      "overview",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/..//evil.example",
      "/.//evil.example",
      "/./\\evil.example",
      "/%2e%2e//evil.example",
      "/a/..//evil.example",
      "/a/%2E%2E/\\evil.example",
      "/overview\u0000",
      "/overview\u007f",
    ]) {
      assert.equal(isSafeRedirect(p), false, JSON.stringify(p));
    }
  });
});
