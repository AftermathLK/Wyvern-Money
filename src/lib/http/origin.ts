/**
 * Whether a request's Origin (or Referer) is this server (plain, so it is unit-tested): the same host the browser
 * used, compared lowercase with default ports dropped, from the first `x-forwarded-host` value else `host`.
 *
 * The scheme: a page served over plain http may not post into the app when the request is known to be https
 * (`x-forwarded-proto`'s first value). The other way round is allowed on purpose: a proxy that ends TLS without
 * saying so (Tailscale Serve, some reverse proxies) leaves Next to fill in `http`, and an https page posting to
 * it is the app's own page.
 */
export interface OriginHeaders {
  host: string | null;
  forwardedHost: string | null;
  forwardedProto: string | null;
}

const first = (v: string | null) => v?.split(",")[0]?.trim() || null;

export function originMatches(source: string | null, h: OriginHeaders): boolean {
  if (!source || source === "null") return false;
  const host = first(h.forwardedHost) ?? h.host?.trim() ?? null;
  if (!host || /[\s/\\@?#]/.test(host)) return false;
  let from: URL;
  try {
    from = new URL(source);
  } catch {
    return false;
  }
  if (from.protocol !== "http:" && from.protocol !== "https:") return false;
  let expected: string;
  try {
    // Parsed with the source's scheme, so "Example.com:443" and "example.com" name the same https host.
    expected = new URL(`${from.protocol}//${host}`).host;
  } catch {
    return false;
  }
  if (from.host !== expected) return false;
  const proto = first(h.forwardedProto)?.toLowerCase();
  if (proto === "https" && from.protocol === "http:") return false;
  return true;
}

/**
 * The address a link made now should open: the one the person is using, by the same headers. Anything in them that isn't
 * plainly a host over http or https gives `appUrl` instead, so a proxy passing on what a visitor made up can't write the link.
 */
export function linkOrigin(h: OriginHeaders, appUrl: string): string {
  const app = new URL(appUrl);
  const host = first(h.forwardedHost) ?? h.host?.trim();
  if (!host || !/^([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d{1,5})?$/i.test(host)) return app.origin;
  const proto = first(h.forwardedProto)?.toLowerCase() ?? (app.host === host.toLowerCase() ? app.protocol.slice(0, -1) : "http");
  if (proto !== "http" && proto !== "https") return app.origin;
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return app.origin;
  }
}

export function originHeadersOf(req: Request): OriginHeaders {
  return {
    host: req.headers.get("host"),
    forwardedHost: req.headers.get("x-forwarded-host"),
    forwardedProto: req.headers.get("x-forwarded-proto"),
  };
}
