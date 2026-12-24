import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { notePeerAddresses, peerOf } from "./peer-address";

/** What each request was noted to come from. `/pass-on` sends it on to itself with its headers, as Next does with some actions. */
const server = http.createServer((req, res) => {
  const { port } = server.address() as AddressInfo;
  if (req.url === "/pass-on") {
    http.get({ host: "127.0.0.1", port, path: "/", headers: req.headers }, (inner) => inner.pipe(res));
    return;
  }
  res.end(peerOf({ get: (name) => [req.headers[name] ?? null].flat()[0] }) ?? "nobody");
});
after(() => server.close());

const ask = (path: string, localAddress: string, headers: Record<string, string> = {}) =>
  new Promise<string>((done, failed) => {
    const { port } = server.address() as AddressInfo;
    http
      .get({ host: "127.0.0.1", port, path, localAddress, headers, agent: false }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d)).on("end", () => done(text));
      })
      .on("error", failed);
  });

test("a request the app sends on to itself keeps the visitor's address; a visitor can't name one", async () => {
  notePeerAddresses();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  assert.equal(await ask("/", "127.0.0.1"), "127.0.0.1");
  // 127.0.0.2 stands for another computer; macOS has no such address unless it is added.
  const other = await ask("/", "127.0.0.2").catch(() => null);
  if (other) {
    assert.equal(other, "127.0.0.2");
    assert.equal(await ask("/pass-on", "127.0.0.2"), "127.0.0.2");
  }
  assert.equal(await ask("/", "127.0.0.1", { "x-wyvern-peer-0000": "10.9.9.9", "x-forwarded-for": "10.9.9.9" }), "127.0.0.1");
});
