import "server-only";
import { and, eq, lt, ne } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/db/schema";
import { cookieSecureMode, sessionTtlMs } from "@/lib/env";
import { clientAddress } from "@/lib/http/client-address";
import { peerOf } from "@/lib/http/peer-address";
import { SESSION_COOKIE } from "./constants";

const MFA_PENDING_TTL_MS = 10 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export type SessionRow = typeof sessions.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export interface SessionWithUser {
  session: SessionRow;
  user: UserRow;
}

/** `ip` is what the last proxy says (or the connection's own address), `peer` the connection's: see `clientAddress`. */
export async function getRequestMeta() {
  const h = await headers();
  const { address: ip, peer } = clientAddress(h.get("x-forwarded-for"), peerOf(h));
  const userAgent = (h.get("user-agent") ?? "").slice(0, 400);
  // A proxy that ends https without saying so leaves "http" here; the page's own address, which the browser sends with a form, tells.
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return { ip, peer, userAgent, isHttps: proto === "https" || !!h.get("origin")?.startsWith("https://") };
}

/** The Secure flag for our cookies: COOKIE_SECURE, or (auto) whether the browser came over https. */
export async function shouldUseSecureCookie(): Promise<boolean> {
  const mode = cookieSecureMode();
  if (mode !== "auto") return mode === "true";
  return (await getRequestMeta()).isHttps;
}

export async function setSessionCookie(token: string, expiresAt: Date) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: await shouldUseSecureCookie(),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
}

export async function readSessionToken(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(SESSION_COOKIE)?.value || null;
}

/** Issue a new DB-backed session and set the cookie. Only callable from Server Actions / Route Handlers. */
export async function createSession(userId: string, opts: { mfaPending?: boolean } = {}) {
  const token = randomToken(32);
  const meta = await getRequestMeta();
  const expiresAt = new Date(Date.now() + (opts.mfaPending ? MFA_PENDING_TTL_MS : sessionTtlMs()));
  const [row] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash: sha256Hex(token),
      mfaPending: !!opts.mfaPending,
      userAgent: meta.userAgent,
      ipAddress: meta.ip,
      expiresAt,
    })
    .returning({ id: sessions.id });
  await setSessionCookie(token, expiresAt);
  return { sessionId: row.id };
}

/** Activity is tracked separately from the absolute expiry shared by the cookie and database. */
export async function validateSessionToken(token: string): Promise<SessionWithUser | null> {
  const rows = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, sha256Hex(token)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const now = Date.now();
  if (row.session.expiresAt.getTime() <= now || !row.user.isActive) {
    await db.delete(sessions).where(eq(sessions.id, row.session.id));
    return null;
  }
  if (!row.session.mfaPending && now - row.session.lastActiveAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastActiveAt: new Date(now) })
      .where(eq(sessions.id, row.session.id));
    row.session.lastActiveAt = new Date(now);
  }
  return row;
}

export async function deleteSession(sessionId: string) {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/** Revoke every session for a user (optionally keeping the current one). */
export async function deleteUserSessions(userId: string, exceptSessionId?: string | null) {
  await db
    .delete(sessions)
    .where(
      exceptSessionId
        ? and(eq(sessions.userId, userId), ne(sessions.id, exceptSessionId))
        : eq(sessions.userId, userId),
    );
}

export async function pruneExpiredSessions() {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
