import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { BlockList, isIP } from "node:net";

/**
 * Where the server may connect when a person typed the address (plain module, cron-safe). A name is checked as it is looked up
 * for the connection itself (`guardedLookup`), so one that leads somewhere else a moment later can't slip through.
 */

/** Never a server someone means: this machine itself, addresses without a network or kept for examples and tests, and cloud hosts' internal services. */
const never = new BlockList();
never.addSubnet("0.0.0.0", 8, "ipv4");
never.addSubnet("127.0.0.0", 8, "ipv4");
never.addSubnet("169.254.0.0", 16, "ipv4");
never.addSubnet("192.0.0.0", 24, "ipv4");
never.addSubnet("192.0.2.0", 24, "ipv4");
never.addSubnet("198.18.0.0", 15, "ipv4");
never.addSubnet("198.51.100.0", 24, "ipv4");
never.addSubnet("203.0.113.0", 24, "ipv4");
never.addSubnet("224.0.0.0", 3, "ipv4");
never.addAddress("::", "ipv6");
never.addAddress("::1", "ipv6");
never.addSubnet("fe80::", 10, "ipv6");
never.addSubnet("ff00::", 8, "ipv6");
never.addSubnet("100::", 64, "ipv6");
never.addSubnet("2001:db8::", 32, "ipv6");
never.addSubnet("2001::", 32, "ipv6"); // Teredo: another address hidden inside

/** Home and office networks, a VPN's addresses (Tailscale's 100.64.0.0/10) and Docker's own networks. */
const local = new BlockList();
local.addSubnet("10.0.0.0", 8, "ipv4");
local.addSubnet("172.16.0.0", 12, "ipv4");
local.addSubnet("192.168.0.0", 16, "ipv4");
local.addSubnet("100.64.0.0", 10, "ipv4");
local.addSubnet("fc00::", 7, "ipv6");
local.addSubnet("64:ff9b:1::", 48, "ipv6"); // a network's own translator to IPv4 addresses, its private ones too

/** The IPv4 address inside one that only stands for it: NAT64 (how IPv6-only networks reach IPv4 servers) and 6to4. Else null. */
function insideOf(ip: string): string | null {
  let host: string;
  try {
    host = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head, tail] = host.split("::");
  const [a, b] = [head, tail ?? ""].map((part) => part.split(":").filter(Boolean));
  const groups = [...a, ...Array.from({ length: tail === undefined ? 0 : 8 - a.length - b.length }, () => "0"), ...b].map((g) => parseInt(g, 16));
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return v4(groups[6], groups[7]);
  return groups[0] === 0x2002 ? v4(groups[1], groups[2]) : null;
}

export type AddressKind = "public" | "local" | "never";

export function addressKind(ip: string): AddressKind {
  const family = isIP(ip);
  if (!family) return "never";
  const inside = family === 6 ? insideOf(ip) : null;
  if (inside) return addressKind(inside);
  const type = family === 6 ? "ipv6" : "ipv4";
  if (never.check(ip, type)) return "never";
  return local.check(ip, type) ? "local" : "public";
}

/** `code` of the error a refused address gives. */
export const REFUSED_ADDRESS = "EREFUSEDADDRESS";

const refusal = () => Object.assign(new Error("That address isn't allowed."), { code: REFUSED_ADDRESS });

const allowed = (ip: string, allowLocal: boolean): boolean => {
  const kind = addressKind(ip);
  return kind === "public" || (kind === "local" && allowLocal);
};

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** `lookup` for `net.connect`/`tls.connect`: the usual one, refused when any address the name has isn't allowed. */
export function guardedLookup(allowLocal: boolean, resolve: typeof dnsLookup = dnsLookup) {
  return (host: string, options: LookupOptions, callback: LookupCallback): void => {
    resolve(host, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      if (!addresses.length || addresses.some((a) => !allowed(a.address, allowLocal))) return callback(refusal(), "", 0);
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/** An address typed as numbers is never looked up, so it is checked before connecting. */
export function refuseTypedAddress(host: string, allowLocal: boolean): void {
  if (isIP(host) && !allowed(host, allowLocal)) throw refusal();
}
