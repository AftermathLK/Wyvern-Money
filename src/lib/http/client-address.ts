import { isIP } from "node:net";

/**
 * Who a request came from (plain module). Two addresses, because one of them can be made up:
 * - `peer`: the other end of the connection, noted by the server itself (`peer-address.ts`). It can't be faked, but behind a
 *   reverse proxy it is the proxy for everyone.
 * - `address`: the last entry of `X-Forwarded-For`, which the proxy next to the app wrote (Next fills in the peer when there is
 *   no such header). The entries before it are whatever the browser sent. Without a proxy the whole header is the visitor's to
 *   write, so nothing may rely on `address` alone: the sign-in limit counts per peer too.
 */
export interface ClientAddress {
  address: string;
  peer: string | null;
}

/** An IP address as it is compared and stored: no port, brackets, zone or IPv4-in-IPv6 prefix; null for anything else. */
export function plainIp(raw: string | null | undefined): string | null {
  let s = (raw ?? "").trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed) s = bracketed[1];
  else if (/^[\d.]+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":"));
  s = s.replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) s = mapped[1];
  return isIP(s) ? s : null;
}

export function clientAddress(forwardedFor: string | null | undefined, peer: string | null | undefined): ClientAddress {
  const from = plainIp(peer);
  const last = plainIp((forwardedFor ?? "").split(",").at(-1));
  return { address: last ?? from ?? "unknown", peer: from };
}
