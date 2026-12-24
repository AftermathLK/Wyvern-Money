import "server-only";
import { eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/lib/db";
import { households, type UserRole } from "@/lib/db/schema";
import { currentMonth, isISOMonth, type ISOMonth } from "@/lib/dates";
import { parseScope, type Scope } from "@/lib/scope";
import { AuthorizationError, toSessionUser, type AuthContext } from "./access";
import { MONTH_COOKIE, SCOPE_COOKIE } from "./constants";
import { readSessionToken, validateSessionToken } from "./session";
import { resolveTrustedProxyUser } from "./trusted-proxy";

/**
 * Data Access Layer — the single authority for "who is asking" and "what may they touch".
 * Every Server Component, Server Action and Route Handler that reads or writes user data starts here.
 * Never accept user / household ids from the client.
 *
 * Account isolation itself lives in the cron-safe `./access` module and is re-exported here.
 */

export * from "./access";

/** Resolve the current request's identity (memoized per request). */
export const getAuth = cache(async (): Promise<AuthContext | null> => {
  const token = await readSessionToken();
  if (token) {
    const res = await validateSessionToken(token);
    if (res && !res.session.mfaPending) {
      return { user: toSessionUser(res.user), sessionId: res.session.id, via: "session" };
    }
  }
  const proxyUser = await resolveTrustedProxyUser(await headers());
  if (proxyUser) return { user: toSessionUser(proxyUser), sessionId: null, via: "proxy" };
  return null;
});

/** Session that passed the password step but still needs TOTP. */
export const getPendingMfaSession = cache(async () => {
  const token = await readSessionToken();
  if (!token) return null;
  const res = await validateSessionToken(token);
  return res && res.session.mfaPending ? res : null;
});

export async function requireSession(): Promise<AuthContext> {
  const auth = await getAuth();
  if (!auth) redirect("/login");
  return auth;
}

export async function requireRole(roles: UserRole[]): Promise<AuthContext> {
  const auth = await requireSession();
  if (!roles.includes(auth.user.role)) throw new AuthorizationError("This action requires a household admin.");
  return auth;
}

export const getHousehold = cache(async (householdId: string) => {
  const row = await db.query.households.findFirst({ where: eq(households.id, householdId) });
  if (!row) throw new AuthorizationError("Household not found.");
  return row;
});

/** Global Scope Switcher value from cookie. */
export async function getScope(): Promise<Scope> {
  return parseScope((await cookies()).get(SCOPE_COOKIE)?.value);
}

/** Global month selector value from cookie (defaults to the household's current month). */
export async function getSelectedMonth(timezone?: string): Promise<ISOMonth> {
  const v = (await cookies()).get(MONTH_COOKIE)?.value;
  return isISOMonth(v) ? v : currentMonth(timezone);
}
