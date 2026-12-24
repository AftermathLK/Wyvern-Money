import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db";
import { INACTIVE_ACCOUNT_TEXT, inactiveReason, type InactiveReason } from "@/lib/finance/account-state";

export { INACTIVE_ACCOUNT_TEXT, inactiveReason, type InactiveReason };
import { accountMembers, accounts, connections, households, transactions, type AccessLevel, type UserRole, type users } from "@/lib/db/schema";
import type { Scope } from "@/lib/scope";

/**
 * Account isolation — the ONE definition of who may see or touch which account.
 *
 * Cron-safe on purpose (no `server-only`, no request APIs): the session-resolving half lives in
 * `dal.ts`, which re-exports everything here. Background jobs (notifications, digests, AI
 * categorization) build a `system` AuthContext for a real user and go through these same helpers,
 * so a digest can never show a user more than the UI would.
 */

export class AuthorizationError extends Error {
  constructor(message = "You do not have access to this resource.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

export interface SessionUser {
  id: string;
  householdId: string;
  email: string;
  displayName: string;
  role: UserRole;
  avatarColor: string | null;
  totpEnabled: boolean;
}

export interface AuthContext {
  user: SessionUser;
  sessionId: string | null;
  /** `system` = a background job acting for this user (never from a request); `token` = a read-only AI token. */
  via: "session" | "proxy" | "system" | "token";
  /** Shared accounts only, whatever the scope: an AI token that leaves its person's personal accounts out. */
  sharedOnly?: boolean;
}

/** The identity fields of a `users` row (no password hash or secrets). */
export function toSessionUser(u: typeof users.$inferSelect): SessionUser {
  return {
    id: u.id,
    householdId: u.householdId,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    avatarColor: u.avatarColor,
    totpEnabled: u.totpEnabled,
  };
}

/** AuthContext for a background job acting on behalf of `user` (cron only). */
export function systemAuthFor(user: SessionUser): AuthContext {
  return { user, sessionId: null, via: "system" };
}

export const isAdmin = (auth: AuthContext) => auth.user.role === "owner" || auth.user.role === "admin";

export const ACCESS_RANK: Record<AccessLevel, number> = { viewer: 1, editor: 2, owner: 3 };

export function hasAccess(level: AccessLevel | null | undefined, min: AccessLevel): boolean {
  return !!level && ACCESS_RANK[level] >= ACCESS_RANK[min];
}

export interface AccessOptions {
  includeArchived?: boolean;
  /** Merged duplicate feeds (sources of another account) are left out of everything by default. */
  includeMerged?: boolean;
}

/**
 * Effective access:
 *   member row for (account, me) AND (I am owner OR account is shared)
 * plus the scope narrowing. Use with a join on account_members for the current user.
 */
function accessConditions(auth: AuthContext, scope: Scope, opts: AccessOptions = {}): SQL {
  const conds: (SQL | undefined)[] = [
    eq(accounts.householdId, auth.user.householdId),
    or(eq(accountMembers.accessLevel, "owner"), eq(accounts.visibility, "shared")),
  ];
  if (scope === "family" || auth.sharedOnly) conds.push(eq(accounts.visibility, "shared"));
  if (scope === "personal") {
    conds.push(eq(accounts.visibility, "personal"), eq(accountMembers.accessLevel, "owner"));
  }
  if (!opts.includeArchived) conds.push(eq(accounts.isArchived, false));
  if (!opts.includeMerged) conds.push(isNull(accounts.mergedIntoId));
  return and(...conds)!;
}

function memberJoin(auth: AuthContext) {
  return and(eq(accountMembers.accountId, accounts.id), eq(accountMembers.userId, auth.user.id));
}

/** Sub-select of account ids the user may see in the given scope (for `inArray`). */
export function accessibleAccountIdsQuery(
  auth: AuthContext,
  scope: Scope = "all",
  opts: AccessOptions = {},
) {
  return db
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(accountMembers, memberJoin(auth))
    .where(accessConditions(auth, scope, opts));
}

/** `foreign`: in another currency than the household's, so it is in none of its totals (`finance/cash-flow.ts`). */
export type AccessibleAccount = typeof accounts.$inferSelect & { accessLevel: AccessLevel; foreign: boolean };

export async function listAccessibleAccounts(
  auth: AuthContext,
  scope: Scope = "all",
  opts: AccessOptions = {},
): Promise<AccessibleAccount[]> {
  const rows = await db
    .select({ account: accounts, accessLevel: accountMembers.accessLevel, base: households.baseCurrency })
    .from(accounts)
    .innerJoin(accountMembers, memberJoin(auth))
    .innerJoin(households, eq(households.id, accounts.householdId))
    .where(accessConditions(auth, scope, opts))
    .orderBy(accounts.sortOrder, accounts.name);
  return rows.map((r) => ({ ...r.account, accessLevel: r.accessLevel, foreign: r.account.currency !== r.base }));
}

/** Effective access level of the current user on an account, or null if none. */
export async function getAccountAccess(auth: AuthContext, accountId: string) {
  const [r] = await db
    .select({ account: accounts, accessLevel: accountMembers.accessLevel, base: households.baseCurrency })
    .from(accounts)
    .innerJoin(accountMembers, memberJoin(auth))
    .innerJoin(households, eq(households.id, accounts.householdId))
    .where(and(eq(accounts.id, accountId), accessConditions(auth, "all", { includeArchived: true, includeMerged: true })))
    .limit(1);
  return r ? { account: r.account, accessLevel: r.accessLevel, foreign: r.account.currency !== r.base } : null;
}

export async function requireAccountAccess(auth: AuthContext, accountId: string, min: AccessLevel) {
  const res = await getAccountAccess(auth, accountId);
  if (!res || !hasAccess(res.accessLevel, min)) throw new AuthorizationError();
  return res;
}

/** An account write refused because the account is archived or merged (its message is for the person). */
export class InactiveAccountError extends AuthorizationError {
  constructor(
    readonly reason: InactiveReason,
    message = INACTIVE_ACCOUNT_TEXT[reason],
  ) {
    super(message);
    this.name = "InactiveAccountError";
  }
}

/**
 * An account a ledger write may change: the caller's access at `min`, not archived, not a merged feed.
 * `text` words the refusal for the page. Recheck with `recheckActiveAccounts` inside the write's
 * transaction: this read happens before it.
 */
export async function requireActiveAccount(
  auth: AuthContext,
  accountId: string,
  min: AccessLevel,
  text: Partial<Record<InactiveReason, string>> = {},
) {
  const res = await requireAccountAccess(auth, accountId, min);
  const reason = inactiveReason(res.account);
  if (reason) throw new InactiveAccountError(reason, text[reason]);
  return res;
}

/**
 * Inside the write's transaction: re-read the accounts under a share lock (ids in order) and refuse
 * when one was archived or merged since it was checked. The lock holds an archive or a merge back
 * until this transaction ends.
 */
export async function recheckActiveAccounts(tx: DbOrTx, accountIds: string[], text: Partial<Record<InactiveReason, string>> = {}) {
  const ids = [...new Set(accountIds)].sort();
  if (!ids.length) return;
  const rows = await tx
    .select({ id: accounts.id, isArchived: accounts.isArchived, mergedIntoId: accounts.mergedIntoId })
    .from(accounts)
    .where(inArray(accounts.id, ids))
    .orderBy(accounts.id)
    .for("share");
  if (rows.length !== ids.length) throw new AuthorizationError();
  for (const r of rows) {
    const reason = inactiveReason(r);
    if (reason) throw new InactiveAccountError(reason, text[reason]);
  }
}

export async function requireTransactionAccess(auth: AuthContext, transactionId: string, min: AccessLevel) {
  const tx = await db.query.transactions.findFirst({
    where: and(eq(transactions.id, transactionId), eq(transactions.householdId, auth.user.householdId)),
  });
  if (!tx) throw new AuthorizationError();
  const access = await requireAccountAccess(auth, tx.accountId, min);
  return { transaction: tx, ...access };
}

/** The same for many rows in one read and one check per account: every one of them, in the order asked for, or a refusal. */
export async function requireTransactionsAccess(auth: AuthContext, transactionIds: readonly string[], min: AccessLevel) {
  const ids = [...new Set(transactionIds)];
  const rows = await db.query.transactions.findMany({
    where: and(inArray(transactions.id, ids), eq(transactions.householdId, auth.user.householdId)),
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (byId.size !== ids.length) throw new AuthorizationError();
  const visibility = new Map<string, "personal" | "shared">();
  for (const accountId of new Set(rows.map((r) => r.accountId))) visibility.set(accountId, (await requireAccountAccess(auth, accountId, min)).account.visibility);
  return ids.map((id) => byId.get(id)!).map((r) => ({ ...r, accountVisibility: visibility.get(r.accountId)! }));
}

/**
 * Connection access: `owner` = the linking user. `editor` = owner OR editor+ on any of its accounts
 * (editors may trigger syncs). `viewer` = any visible account in the connection.
 */
export async function requireConnectionAccess(auth: AuthContext, connectionId: string, min: AccessLevel) {
  const conn = await db.query.connections.findFirst({
    where: and(eq(connections.id, connectionId), eq(connections.householdId, auth.user.householdId)),
  });
  if (!conn) throw new AuthorizationError();
  if (conn.userId === auth.user.id) return { connection: conn, accessLevel: "owner" as AccessLevel };
  const rows = await db
    .select({ accessLevel: accountMembers.accessLevel })
    .from(accounts)
    .innerJoin(accountMembers, memberJoin(auth))
    .where(and(eq(accounts.connectionId, connectionId), accessConditions(auth, "all", { includeArchived: true, includeMerged: true })));
  const best = rows.reduce<AccessLevel | null>(
    (acc, r) => (!acc || ACCESS_RANK[r.accessLevel] > ACCESS_RANK[acc] ? r.accessLevel : acc),
    null,
  );
  // Said only to someone who sees an account of it: to anyone else the connection isn't there.
  if (best && min === "owner") throw new AuthorizationError("Only the person who linked this connection can do that.");
  if (!best || !hasAccess(best, min)) throw new AuthorizationError();
  return { connection: conn, accessLevel: best };
}
