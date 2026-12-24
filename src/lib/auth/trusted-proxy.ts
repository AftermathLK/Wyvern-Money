import "server-only";
import { and, eq } from "drizzle-orm";
import { safeEqual } from "@/lib/crypto";
import { db } from "@/lib/db";
import { systemSettings, users } from "@/lib/db/schema";
import { trustedProxyEnv } from "@/lib/env";
import { PROXY_SECRET_HEADER } from "./constants";
import { identityHeaderProblem, proxyIdentityEmail } from "./proxy-header";

export const TRUSTED_PROXY_SETTING = "trusted_proxy_enabled";

/**
 * True only when the identity header can name a person (`identityHeaderProblem`, which Settings shows),
 * the env secret exists AND the owner switched the mode on in Settings.
 */
export async function isTrustedProxyEnabled(): Promise<boolean> {
  const { header, secret } = trustedProxyEnv();
  if (!secret || identityHeaderProblem(header)) return false;
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, TRUSTED_PROXY_SETTING) });
  return row?.value === true;
}

/**
 * Resolve the user asserted by a trusted reverse proxy (Authelia/Authentik/oauth2-proxy ...).
 * Requires the shared secret header (timing-safe) and an existing, active user. Never provisions.
 */
export async function resolveTrustedProxyUser(h: Headers) {
  const { header, secret } = trustedProxyEnv();
  if (!secret || identityHeaderProblem(header)) return null;
  const provided = h.get(PROXY_SECRET_HEADER);
  if (!provided || !safeEqual(provided, secret)) return null;
  const email = proxyIdentityEmail(h.get(header));
  if (!email) return null;
  if (!(await isTrustedProxyEnabled())) return null;
  const user = await db.query.users.findFirst({ where: and(eq(users.email, email), eq(users.isActive, true)) });
  return user ?? null;
}
