import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { fetchFailureKind } from "@/lib/http/fetch-failure";

const failed = (cause: unknown) => Object.assign(new TypeError("fetch failed"), { cause });

describe("fetch failure kinds", () => {
  test("by the cause's code or message", () => {
    assert.equal(fetchFailureKind(failed(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }))), "dns");
    assert.equal(fetchFailureKind(failed(Object.assign(new Error("connect"), { code: "ECONNREFUSED" }))), "refused");
    assert.equal(fetchFailureKind(failed({ message: "", errors: [{ code: "ECONNREFUSED" }] })), "refused");
    assert.equal(fetchFailureKind(failed(Object.assign(new Error("cert"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }))), "tls");
    assert.equal(fetchFailureKind(failed(new Error("other side closed"))), "network");
    assert.equal(fetchFailureKind(Object.assign(new Error("aborted"), { name: "TimeoutError" })), "timeout");
    assert.equal(fetchFailureKind("not an error"), "network");
  });

  test("a refused redirect is told apart from a network failure", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: "/elsewhere" });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const err = await fetch(`http://127.0.0.1:${port}/`, { redirect: "error" }).then(() => null, (e: unknown) => e);
      assert.equal(fetchFailureKind(err), "redirect");
    } finally {
      server.close();
    }
  });
});
