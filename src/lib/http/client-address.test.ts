import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { clientAddress, plainIp } from "./client-address";
import { notePeerAddresses, peerOf } from "./peer-address";

describe("who a request came from", () => {
  test("the last proxy's entry counts, never the ones a browser put before it", () => {
    assert.deepEqual(clientAddress("203.0.113.9", "172.17.0.1"), { address: "203.0.113.9", peer: "172.17.0.1" });
    assert.deepEqual(clientAddress("1.1.1.1, 2.2.2.2 , 203.0.113.9", "172.17.0.1"), { address: "203.0.113.9", peer: "172.17.0.1" });
  });

  test("without a proxy it is the connection's own address", () => {
    assert.deepEqual(clientAddress(null, "::ffff:192.168.1.20"), { address: "192.168.1.20", peer: "192.168.1.20" });
    assert.deepEqual(clientAddress("::ffff:192.168.1.20", "::ffff:192.168.1.20"), { address: "192.168.1.20", peer: "192.168.1.20" });
  });

  test("a header that is no address falls back to the connection's", () => {
    for (const h of ["unknown", "", "x".repeat(500), "203.0.113.9, ", "300.1.1.1"]) assert.equal(clientAddress(h, "192.168.1.20").address, "192.168.1.20");
    assert.deepEqual(clientAddress("unknown", null), { address: "unknown", peer: null });
  });

  test("one address is written one way", () => {
    const same: [string, string | null][] = [
      ["203.0.113.9:51234", "203.0.113.9"],
      ["[2001:DB8::1]:443", "2001:db8::1"],
      ["[2001:db8::1]", "2001:db8::1"],
      ["fe80::1%eth0", "fe80::1"],
      ["2001:db8::1", "2001:db8::1"],
      ["::ffff:10.0.0.5", "10.0.0.5"],
      ["localhost", null],
    ];
    for (const [raw, want] of same) assert.equal(plainIp(raw), want, raw);
  });

  test("the socket's address reaches the app whatever headers are sent", async () => {
    assert.equal(peerOf(new Headers({ "x-wyvern-peer": "9.9.9.9" })), null, "nothing noted before startup");
    notePeerAddresses();
    const seen: ReturnType<typeof clientAddress>[] = [];
    const server = createServer((req, res) => {
      const h = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
      seen.push(clientAddress(h.get("x-forwarded-for"), peerOf(h)));
      res.end();
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const ask = (headers: Record<string, string>) =>
      new Promise<void>((resolve, reject) =>
        request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", headers, agent: false }, (res) => res.resume().on("end", resolve))
          .on("error", reject)
          .end(),
      );
    try {
      await ask({});
      await ask({ "X-Forwarded-For": "8.8.8.8", "X-Wyvern-Peer": "9.9.9.9" });
    } finally {
      server.close();
    }
    assert.deepEqual(seen, [
      { address: "127.0.0.1", peer: "127.0.0.1" },
      { address: "8.8.8.8", peer: "127.0.0.1" },
    ]);
  });
});
