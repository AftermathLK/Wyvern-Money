import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { CSP_HEADER, contentSecurityPolicy, NONCE_HEADER, PLAID_SCRIPT, STATIC_PAGE_POLICY } from "./csp";

const parse = (policy: string) => Object.fromEntries(policy.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));

describe("content security policy", () => {
  test("scripts run only with the nonce; nothing inline, no eval outside development", () => {
    const p = parse(contentSecurityPolicy("abc"));
    assert.deepEqual(p["script-src"], ["'self'", "'nonce-abc'", "'wasm-unsafe-eval'", PLAID_SCRIPT]);
    assert.ok(parse(contentSecurityPolicy("abc", true))["script-src"].includes("'unsafe-eval'"));
  });

  test("the only other servers are Plaid's, and nothing may frame or re-base a page", () => {
    const p = parse(contentSecurityPolicy("abc"));
    const outside = Object.entries(p).flatMap(([name, v]) => v.filter((s) => s.includes("://")).map((s) => `${name} ${s}`));
    assert.deepEqual(outside, [
      "script-src https://cdn.plaid.com/link/v2/stable/link-initialize.js",
      "connect-src https://production.plaid.com",
      "connect-src https://sandbox.plaid.com",
      "frame-src https://cdn.plaid.com",
    ]);
    for (const none of ["object-src", "base-uri", "frame-ancestors"]) assert.deepEqual(p[none], ["'none'"]);
    assert.ok(!Object.values(p).flat().some((s) => s === "*" || s === "https:" || s === "http:"));
    // Home installs run on plain http, where this would break every page.
    assert.ok(!("upgrade-insecure-requests" in p));
  });

  const ask = (path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`http://money.example.test${path}`, { headers: { cookie: "dm_session=x", ...headers } }));

  test("each page gets its own nonce, the same one in the answer and in what the page renders with", () => {
    const [a, b] = [ask("/overview"), ask("/overview")].map((res) => ({
      sent: res.headers.get(CSP_HEADER)!,
      rendered: res.headers.get(`x-middleware-request-${CSP_HEADER.toLowerCase()}`),
      nonce: res.headers.get(`x-middleware-request-${NONCE_HEADER}`)!,
    }));
    assert.ok(a.nonce.length >= 22);
    assert.ok(a.sent.includes(`'nonce-${a.nonce}'`));
    assert.equal(a.rendered, a.sent);
    assert.notEqual(a.nonce, b.nonce);
  });

  test("a nonce or policy sent by the browser is replaced, and its other headers stay", () => {
    const res = ask("/login", { [NONCE_HEADER]: "mine", [CSP_HEADER]: "script-src 'nonce-mine'", "x-forwarded-for": "203.0.113.9" });
    assert.ok(!res.headers.get(CSP_HEADER)!.includes("mine"));
    assert.notEqual(res.headers.get(`x-middleware-request-${NONCE_HEADER}`), "mine");
    assert.equal(res.headers.get("x-middleware-request-x-forwarded-for"), "203.0.113.9");
  });

  test("the offline page, a plain file, runs nothing and works without", async () => {
    const { default: config } = await import("../../../next.config");
    const rules = (await config.headers!()).filter((r) => r.source === "/offline.html").flatMap((r) => r.headers);
    assert.deepEqual(rules, [{ key: CSP_HEADER, value: STATIC_PAGE_POLICY }]);
    const p = parse(STATIC_PAGE_POLICY);
    assert.deepEqual([p["default-src"], p["script-src"]], [["'none'"], undefined]);
    const page = readFileSync(new URL("../../../public/offline.html", import.meta.url), "utf8");
    assert.doesNotMatch(page, /<script|\son[a-z]+=|javascript:/i);
  });

  test("answers that aren't pages keep the headers their routes give them", () => {
    assert.equal(ask("/api/card-images?s=x").headers.get(CSP_HEADER), null);
  });
});
