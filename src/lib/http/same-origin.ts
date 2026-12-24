import "server-only";
import { originHeadersOf, originMatches } from "./origin";

/**
 * CSRF guard for cookie-authenticated Route Handlers (Server Actions have their own). A mutating
 * request must carry an Origin (or, failing that, Referer) whose host matches the Host the browser
 * used (`originMatches`: lowercase, default ports, no http page into an https request). SameSite=Lax already
 * blocks cross-site POSTs with our cookie; this is the second layer.
 */
export function isSameOrigin(req: Request): boolean {
  return originMatches(req.headers.get("origin") ?? req.headers.get("referer"), originHeadersOf(req));
}
