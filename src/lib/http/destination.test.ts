import assert from "node:assert/strict";
import type { lookup, LookupAddress } from "node:dns";
import { describe, test } from "node:test";
import { addressKind, guardedLookup, REFUSED_ADDRESS, refuseTypedAddress } from "./destination";

describe("where the server may connect", () => {
  test("this machine, link-local and cloud-internal addresses are never allowed", () => {
    for (const ip of ["127.0.0.1", "127.8.9.1", "0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "not an ip"]) {
      assert.equal(addressKind(ip), "never", ip);
    }
  });

  test("home networks, VPNs and Docker's are local, the rest public", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.10", "100.64.0.1", "fd00::5", "::ffff:192.168.1.10"]) assert.equal(addressKind(ip), "local", ip);
    for (const ip of ["93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::1", "::ffff:8.8.8.8"]) assert.equal(addressKind(ip), "public", ip);
  });

  test("an address that only stands for an IPv4 one is judged by that one", () => {
    for (const [ip, kind] of [
      ["64:ff9b::7f00:1", "never"], ["64:ff9b::127.0.0.1", "never"], ["64:ff9b::a9fe:a9fe", "never"], ["64:FF9B:0:0:0:0:C0A8:010A", "local"], ["64:ff9b::808:808", "public"],
      ["2002:7f00:1::", "never"], ["2002:c0a8:10a::1", "local"], ["2002:808:808::1", "public"], ["64:ff9b:1::c0a8:10a", "local"], ["2001:0:4136:e378:8000:63bf:3fff:fdd2", "never"],
    ] as const) assert.equal(addressKind(ip), kind, ip);
  });

  test("addresses kept for examples and tests lead nowhere", () => {
    for (const ip of ["192.0.0.1", "192.0.2.1", "198.18.0.1", "198.19.255.1", "198.51.100.7", "203.0.113.9", "240.0.0.1", "100::1", "2001:db8::1"]) assert.equal(addressKind(ip), "never", ip);
    for (const ip of ["192.0.1.1", "198.20.0.1", "2001:4860:4860::8888", "100:1::1"]) assert.equal(addressKind(ip), "public", ip);
  });

  const ask = (found: string[], allowLocal: boolean, all: boolean) =>
    new Promise<string | LookupAddress[]>((resolve) => {
      const stub = ((_h: string, _o: object, cb: (e: null, a: LookupAddress[]) => void) =>
        cb(null, found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })))) as unknown as typeof lookup;
      guardedLookup(allowLocal, stub)("mail.example.test", { all }, (err, address) => resolve(err ? String(err.code) : address));
    });

  test("a name is judged by where it leads, and one bad address is enough", async () => {
    assert.equal(await ask(["93.184.216.34"], false, false), "93.184.216.34");
    assert.deepEqual(await ask(["2606:4700::1", "93.184.216.34"], false, true), [
      { address: "2606:4700::1", family: 6 },
      { address: "93.184.216.34", family: 4 },
    ]);
    assert.equal(await ask(["192.168.1.10"], false, true), REFUSED_ADDRESS);
    assert.equal(await ask(["192.168.1.10"], true, false), "192.168.1.10");
    assert.equal(await ask(["93.184.216.34", "127.0.0.1"], true, true), REFUSED_ADDRESS);
    assert.equal(await ask([], true, true), REFUSED_ADDRESS);
  });

  test("an address typed as numbers is judged before connecting", () => {
    assert.throws(() => refuseTypedAddress("192.168.1.10", false), { code: REFUSED_ADDRESS });
    assert.throws(() => refuseTypedAddress("127.0.0.1", true), { code: REFUSED_ADDRESS });
    refuseTypedAddress("192.168.1.10", true);
    refuseTypedAddress("imap.example.test", false);
  });
});
