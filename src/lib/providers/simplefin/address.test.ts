import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { isSimplefinUrl } from "./address";
import { claimSimplefinSetupToken, simplefinAdapter } from "./index";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** Answers with `body` and notes where it was asked. */
function stub(body: string): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    asked.push(String(input));
    return new Response(body);
  }) as typeof fetch;
  return asked;
}
const token = (url: string) => Buffer.from(url).toString("base64");
const CLAIM = "https://beta-bridge.simplefin.org/simplefin/claim/abc";
const ACCESS = "https://user:pass@beta-bridge.simplefin.org/simplefin";

describe("where the SimpleFIN adapter connects", () => {
  test("only SimpleFIN's own addresses, over https on the usual port", () => {
    for (const ok of [CLAIM, ACCESS, "https://bridge.simplefin.org:443/x", "https://SimpleFIN.org/x"]) assert.equal(isSimplefinUrl(ok), true, ok);
    for (const no of [
      "http://bridge.simplefin.org/x",
      "https://bridge.simplefin.org:8443/x",
      "https://simplefin.org.example.test/x",
      "https://notsimplefin.org/x",
      "https://simplefin.org@192.168.1.1/x",
      "https://192.168.1.1/x",
      "https://localhost/x",
      "nonsense",
    ]) {
      assert.equal(isSimplefinUrl(no), false, no);
    }
  });

  test("a setup token leading anywhere else is refused before anything is sent", async () => {
    const asked = stub(ACCESS);
    for (const url of ["https://192.168.1.1/claim", "https://collector.example.test/claim", "http://bridge.simplefin.org/claim"]) {
      await assert.rejects(claimSimplefinSetupToken(token(url)), /isn't from SimpleFIN Bridge/);
    }
    assert.deepEqual(asked, []);
    assert.equal(await claimSimplefinSetupToken(token(CLAIM)), ACCESS);
    assert.deepEqual(asked, [CLAIM]);
  });

  test("so is an answer that leads elsewhere, and a saved address at the next sync", async () => {
    stub("https://user:pass@192.168.1.1/simplefin");
    await assert.rejects(claimSimplefinSetupToken(token(CLAIM)), /isn't one of its own addresses/);
    const asked = stub("{}");
    const context = {
      timezone: "UTC",
      credentials: { accessUrl: "https://user:pass@192.168.1.1/simplefin" },
      providerConfig: null,
      lastSuccessAt: null,
      settings: {},
      metadata: {},
      rateLimit: { date: "2026-12-20", count: 0 },
      knownAccounts: [],
    } as unknown as Parameters<typeof simplefinAdapter.syncConnection>[0];
    await assert.rejects(simplefinAdapter.syncConnection(context, { trigger: "scheduled", today: "2026-12-20" }), { code: "config" });
    assert.deepEqual(asked, []);
  });
});
