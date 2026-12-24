import { randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";

/**
 * The real other end of each connection. Pages and actions only see headers, and Next writes the socket's address into
 * `X-Forwarded-For` only when the visitor didn't send one, so a visitor could name any address. Node announces every request
 * before the app sees it: the socket's address goes into a header whose name is made up at each start, so nobody can send it. Next sends some
 * requests on to itself (an action posted to another page than its own): those come from this machine and already carry the header, so
 * the visitor's address stays in it.
 */
const g = globalThis as unknown as { __wyvernPeerHeader?: string };

const isLoopback = (address: string) => address === "::1" || /^(::ffff:)?127\./.test(address);

/** Called once at startup (`instrumentation.ts`). */
export function notePeerAddresses(): void {
  if (g.__wyvernPeerHeader) return;
  const name = `x-wyvern-peer-${randomBytes(16).toString("hex")}`;
  g.__wyvernPeerHeader = name;
  subscribe("http.server.request.start", (message) => {
    const { request, socket } = message as { request: IncomingMessage; socket: Socket };
    const from = socket.remoteAddress ?? "";
    if (request.headers[name] && isLoopback(from)) return;
    request.headers[name] = from;
  });
}

/** The socket's address for this request, or null when it wasn't noted. */
export const peerOf = (h: { get(name: string): string | null }): string | null => (g.__wyvernPeerHeader ? h.get(g.__wyvernPeerHeader) : null);
