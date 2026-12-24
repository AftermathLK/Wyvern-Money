import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchPsaCert, PSA_CERT_URL, PsaError } from "./psa";

/** A stub fetch that records the request and answers with `status` and `body` (synthetic, never PSA's real data). */
function stub(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.url = String(url);
    seen.init = init;
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const kindOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (err) {
    return err instanceof PsaError ? err.kind : `other: ${String(err)}`;
  }
};

describe("PSA cert lookup", () => {
  it("sends only the cert number, with the key as a bearer header, and reads the cert", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const body = { PSACert: { CertNumber: "12345678", Year: "2021", Brand: "POKEMON SWSH", Subject: "PIKACHU", CardNumber: "25", CardGrade: "MINT 9", Category: "TCG CARDS" } };
    const d = await fetchPsaCert("test-token", "12345678", stub(200, body, seen));
    assert.equal(seen.url, `${PSA_CERT_URL}12345678`);
    const headers = seen.init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, "bearer test-token");
    assert.equal(seen.init?.redirect, "error");
    assert.equal(seen.init?.body, undefined);
    assert.deepEqual(d, { grader: "psa", cert: "12345678", kind: "card", name: "PIKACHU", setName: "2021 POKEMON SWSH", number: "25", grade: "PSA MINT 9" });
  });
  it("encodes the number into the path", async () => {
    const seen: { url?: string } = {};
    await kindOf(fetchPsaCert("t", "AB/../12", stub(200, {}, seen)));
    assert.equal(seen.url, `${PSA_CERT_URL}AB%2F..%2F12`);
  });
  it("turns PSA's answers into kinds, never its own text", async () => {
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(200, { IsValidRequest: true, ServerMessage: "No data found" }))), "not_found");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(200, { PSACert: null, IsValidRequest: true, ServerMessage: "x" }))), "not_found");
    assert.equal(await kindOf(fetchPsaCert("t", "x", stub(200, { IsValidRequest: false, ServerMessage: "Invalid CertNo" }))), "invalid");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(200, { PSACert: { CertNumber: "1", Subject: "" } }))), "answer");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(200, "<xml/>"))), "answer");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(200, { PSACert: "nope" }))), "answer");
    assert.equal(await kindOf(fetchPsaCert("t", "", stub(204, null))), "invalid");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(500, "Internal error with secrets"))), "key");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(401, {}))), "key");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(429, {}))), "used_up");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(404, {}))), "not_found");
    assert.equal(await kindOf(fetchPsaCert("t", "1", stub(400, {}))), "answer");
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    assert.equal(await kindOf(fetchPsaCert("t", "1", down)), "network");
  });
});
