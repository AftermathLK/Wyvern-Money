/**
 * Which Paperless servers a person may link (plain module). The app asks for documents from inside the home network, so where
 * it may ask is the household's decision: an owner or admin links any address, which allows it for everyone, and a member only
 * one that is allowed. An address counts by its server (scheme, name and port), whatever the path.
 */
export const PAPERLESS_ADDRESSES_MAX = 20;

export const paperlessServer = (baseUrl: string): string => new URL(baseUrl).origin;

export function mayUsePaperless(role: "owner" | "admin" | "member", baseUrl: string, allowed: readonly string[]): boolean {
  return role !== "member" || allowed.includes(paperlessServer(baseUrl));
}

export const NOT_ALLOWED_PAPERLESS =
  "That Paperless address isn't allowed yet. Ask an owner or admin to add it under Settings → Household → Paperless, then try again.";
