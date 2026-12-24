import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db";
import { loginAttempts } from "@/lib/db/schema";

/**
 * Brute-force protection backed by `login_attempts`.
 * - Progressive delay on each failure (250ms · 2^n, capped at 8s).
 * - 5 consecutive failures (per email OR per IP) within 15 minutes → locked for 15 minutes.
 * - 30 failures within 15 minutes over one connection address (`peer`), whatever addresses they claimed → locked until fewer
 *   than 30 are that recent. The IP is what a header says (`clientAddress`), so without this a new made-up one with every
 *   try would never reach the limit. Behind a reverse proxy the peer is everyone's, hence the higher number, and hence the
 *   exception: somebody who signed in from this address before isn't held up by strangers' tries (`signedInHere`). An address
 *   can be made up, so that lifts nothing but this limit: five wrong tries still lock the email.
 * - A try is reserved before it is checked (`reserveLoginAttempt`): it counts as a failure until
 *   `settleLoginAttempt` records how it went, so parallel guesses can't all slip in under the limit.
 */
export const MAX_CONSECUTIVE_FAILURES = 5;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_PEER = 30;
/** First key of the two-key advisory locks taken while reserving (a key space of its own). */
const LOGIN_LOCK_SPACE = 7274;

type Attempt = { success: boolean; attemptedAt: Date };

function consecutiveFailures(rows: Attempt[]): { count: number; lastFailureAt: Date | null } {
  let count = 0;
  let lastFailureAt: Date | null = null;
  for (const row of rows) {
    if (row.success) break;
    count++;
    lastFailureAt ??= row.attemptedAt;
  }
  return { count, lastFailureAt };
}

async function recentAttempts(q: DbOrTx, field: "email" | "ip", value: string): Promise<Attempt[]> {
  const since = new Date(Date.now() - FAILURE_WINDOW_MS - LOCKOUT_MS);
  const column = field === "email" ? loginAttempts.email : loginAttempts.ipAddress;
  return q
    .select({ success: loginAttempts.success, attemptedAt: loginAttempts.attemptedAt })
    .from(loginAttempts)
    .where(and(eq(column, value), gte(loginAttempts.attemptedAt, since)))
    .orderBy(desc(loginAttempts.attemptedAt), desc(loginAttempts.id))
    .limit(MAX_CONSECUTIVE_FAILURES * 4);
}

/** Where a try comes from (`getRequestMeta`). */
export interface AttemptOrigin {
  ip: string;
  peer: string | null;
}

/** The moment the peer's 30th newest failure is 15 minutes old, or null when it has fewer than that. */
async function peerLockedUntil(q: DbOrTx, peer: string): Promise<number | null> {
  const [row] = await q
    .select({ at: loginAttempts.attemptedAt })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.peerAddress, peer), eq(loginAttempts.success, false), gte(loginAttempts.attemptedAt, new Date(Date.now() - FAILURE_WINDOW_MS))))
    .orderBy(desc(loginAttempts.attemptedAt), desc(loginAttempts.id))
    .offset(MAX_FAILURES_PER_PEER - 1)
    .limit(1);
  return row ? row.at.getTime() + FAILURE_WINDOW_MS : null;
}

/** How long an address where somebody signed in stays theirs (`pruneLoginAttempts` keeps the rows as long). */
const KNOWN_ADDRESS_MS = 30 * 86_400_000;

/** Whether this person got in all the way from this address lately; `key` is their email, with what they are trying before it. */
async function signedInHere(q: DbOrTx, key: string, ip: string): Promise<boolean> {
  const email = key.replace(/^(2fa|passkey|reauth):/, "");
  const [row] = await q
    .select({ id: loginAttempts.id })
    .from(loginAttempts)
    .where(
      and(
        inArray(loginAttempts.email, [email, `2fa:${email}`, `passkey:${email}`]),
        eq(loginAttempts.ipAddress, ip),
        eq(loginAttempts.success, true),
        ne(loginAttempts.reason, "password_ok_mfa_pending"),
        gte(loginAttempts.attemptedAt, new Date(Date.now() - KNOWN_ADDRESS_MS)),
      ),
    )
    .limit(1);
  return !!row;
}

export type LoginGate = { allowed: true; failures: number } | { allowed: false; retryAfterSeconds: number };

async function loginGate(q: DbOrTx, email: string, { ip, peer }: AttemptOrigin): Promise<LoginGate> {
  const [byEmail, byIp, peerUntil] = await Promise.all([
    recentAttempts(q, "email", email),
    recentAttempts(q, "ip", ip),
    peer ? peerLockedUntil(q, peer) : null,
  ]);
  const e = consecutiveFailures(byEmail);
  const i = consecutiveFailures(byIp);
  const now = Date.now();
  let retryAt = peerUntil && !(await signedInHere(q, email, ip)) ? peerUntil : 0;
  for (const f of [e, i]) {
    if (f.count >= MAX_CONSECUTIVE_FAILURES && f.lastFailureAt) {
      const until = f.lastFailureAt.getTime() + LOCKOUT_MS;
      if (until > now) retryAt = Math.max(retryAt, until);
    }
  }
  if (retryAt > now) return { allowed: false, retryAfterSeconds: Math.ceil((retryAt - now) / 1000) };
  return { allowed: true, failures: Math.max(e.count, i.count) };
}

export type LoginReservation = { allowed: true; failures: number; attemptId: number } | { allowed: false; retryAfterSeconds: number };

/**
 * Before checking a password, code or passkey: under a lock per key, then per address, then per peer (always in
 * that order, so two reservations never wait on each other in a circle), count the recent failures and,
 * when the try is allowed, record it as a failure (`pending`). `failures` excludes this try. A try
 * that never settles (a crash) stays one failure.
 */
export async function reserveLoginAttempt(key: string, origin: AttemptOrigin): Promise<LoginReservation> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOGIN_LOCK_SPACE}::int, hashtext(${`key:${key}`}))`);
    await tx.execute(sql`select pg_advisory_xact_lock(${LOGIN_LOCK_SPACE}::int, hashtext(${`ip:${origin.ip}`}))`);
    if (origin.peer) await tx.execute(sql`select pg_advisory_xact_lock(${LOGIN_LOCK_SPACE}::int, hashtext(${`peer:${origin.peer}`}))`);
    const gate = await loginGate(tx, key, origin);
    if (!gate.allowed) return gate;
    const [row] = await tx
      .insert(loginAttempts)
      .values({ email: key, ipAddress: origin.ip, peerAddress: origin.peer, success: false, reason: "pending" })
      .returning({ id: loginAttempts.id });
    return { ...gate, attemptId: row.id };
  });
}

/** How a reserved try went. */
export async function settleLoginAttempt(attemptId: number, success: boolean, reason: string) {
  await db.update(loginAttempts).set({ success, reason }).where(eq(loginAttempts.id, attemptId));
}

/** A new password set on the server: the wrong tries that would still hold its person up are forgotten. */
export async function forgetFailedTries(q: DbOrTx, email: string) {
  await q
    .delete(loginAttempts)
    .where(
      and(
        inArray(loginAttempts.email, [email, `2fa:${email}`, `passkey:${email}`, `reauth:${email}`]),
        eq(loginAttempts.success, false),
        gte(loginAttempts.attemptedAt, new Date(Date.now() - FAILURE_WINDOW_MS - LOCKOUT_MS)),
      ),
    );
}

export function progressiveDelayMs(previousFailures: number): number {
  return Math.min(250 * 2 ** previousFailures, 8000);
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function pruneLoginAttempts(olderThanDays = 30) {
  await db
    .delete(loginAttempts)
    .where(lt(loginAttempts.attemptedAt, new Date(Date.now() - olderThanDays * 86_400_000)));
}
