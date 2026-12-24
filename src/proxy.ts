import { NextResponse, type NextRequest } from "next/server";
import { PROXY_SECRET_HEADER, PUBLIC_PATHS, SESSION_COOKIE } from "@/lib/auth/constants";
import { contentSecurityPolicy, CSP_HEADER, NONCE_HEADER } from "@/lib/http/csp";

/**
 * Next.js 16 proxy — OPTIMISTIC redirects only. It never grants access: every page, action and
 * route handler re-validates the session through the Data Access Layer (src/lib/auth/dal.ts).
 * It also gives every page its Content Security Policy, with a nonce made for that one request: in the request headers, where
 * Next and the root layout read it while rendering, and in the answer, where the browser enforces it.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const hasSession = !!request.cookies.get(SESSION_COOKIE)?.value;
  const hasProxyAssertion = !!request.headers.get(PROXY_SECRET_HEADER);

  if (!isPublic && !hasSession && !hasProxyAssertion) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  // Files and JSON aren't pages: their routes set what they need themselves (`storedFileHeaders`).
  if (pathname.startsWith("/api/")) return NextResponse.next();

  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set(NONCE_HEADER, nonce);
  headers.set(CSP_HEADER, policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CSP_HEADER, policy);
  return response;
}

export const config = {
  // Skip static assets, PWA files, and Next internals. Backup restores and receipts are skipped too:
  // proxy would buffer an upload's body (capped at 10 MB), and those routes check the session themselves.
  // The AI access endpoint (api/mcp) takes a bearer token, never a cookie, and checks it itself.
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|icons/|sw\\.js|manifest\\.webmanifest|offline\\.html|robots\\.txt|apple-icon|icon|api/backup/restore|api/receipts|api/collection-photos|api/collection-receipts|api/mcp|ocr-assets/|third-party-notices\\.txt).*)",
  ],
};
