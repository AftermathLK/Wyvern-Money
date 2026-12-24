import { PROXY_SECRET_HEADER } from "./constants";

/**
 * Headers that carry something other than who the person is: a browser or the proxy itself sets them,
 * so naming one as the identity header is a mistake (plain module, shared with Settings).
 * oauth2-proxy's `X-Forwarded-Email` and `X-Forwarded-User` are identity headers and stay allowed.
 */
const NOT_IDENTITY = new Set([
  PROXY_SECRET_HEADER,
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "origin",
  "referer",
  "user-agent",
  "content-type",
  "content-length",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-forwarded-prefix",
  "x-real-ip",
]);

/** Why `TRUSTED_PROXY_HEADER` can't name the person (header SSO then stays off), or null when it can. */
export function identityHeaderProblem(header: string): string | null {
  const name = header.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(name)) return "TRUSTED_PROXY_HEADER must be a plain header name (letters, digits and dashes).";
  if (NOT_IDENTITY.has(name)) return `TRUSTED_PROXY_HEADER can't be ${name}: that header doesn't say who the person is.`;
  return null;
}

/** The one email a proxy's identity header names, or null (empty, or several values joined by commas). */
export function proxyIdentityEmail(value: string | null): string | null {
  const email = value?.trim().toLowerCase();
  return email && !email.includes(",") ? email : null;
}
