/** Shared, dependency-free auth constants (safe to import from proxy.ts and client code). */
export const SESSION_COOKIE = "dm_session";
export const SCOPE_COOKIE = "dm_scope";
export const MONTH_COOKIE = "dm_month";
export const SIDEBAR_COOKIE = "dm_sidebar";
export const PROXY_SECRET_HEADER = "x-wyvern-proxy-secret";

export const PUBLIC_PATHS = ["/login", "/setup", "/invite", "/offline", "/api/health"];

/** A path of this app, read the way a browser reads it: "/..//evil.example" and "/\\evil.example" lead to another site. */
export function isSafeRedirect(path: string | null | undefined): path is string {
  // Control characters (a tab or newline browsers drop, so "/\t/evil.example" reads as "//evil.example") never.
  if (!path || !path.startsWith("/") || /[\x00-\x1f\x7f]/.test(path)) return false;
  const here = "http://app.invalid";
  try {
    const to = new URL(path, here);
    return to.origin === here && !to.pathname.startsWith("//");
  } catch {
    return false;
  }
}
