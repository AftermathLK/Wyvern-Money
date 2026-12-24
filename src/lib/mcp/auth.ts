import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { toSessionUser, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { aiAccessTokens, users } from "@/lib/db/schema";
import { hashAccessToken } from "./token";

export interface TokenAuth {
  auth: AuthContext;
  tokenId: string;
  includePersonal: boolean;
}

/** `last_used_at` is written at most this often per token. */
const TOUCH_MS = 60_000;

/**
 * The person a token reads as, or null (unknown, expired, or its person deactivated). The AuthContext
 * is the token owner's: roles never widen it, and without `include_personal` it sees shared accounts only.
 */
export async function authenticateAiToken(token: string): Promise<TokenAuth | null> {
  const rows = await db
    .select({ token: aiAccessTokens, user: users })
    .from(aiAccessTokens)
    .innerJoin(users, eq(users.id, aiAccessTokens.userId))
    .where(eq(aiAccessTokens.tokenHash, hashAccessToken(token)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const now = Date.now();
  if (row.token.expiresAt.getTime() <= now || !row.user.isActive || row.user.householdId !== row.token.householdId) return null;
  if (!row.token.lastUsedAt || now - row.token.lastUsedAt.getTime() > TOUCH_MS) {
    await db.update(aiAccessTokens).set({ lastUsedAt: new Date(now) }).where(eq(aiAccessTokens.id, row.token.id));
  }
  return {
    auth: { user: toSessionUser(row.user), sessionId: null, via: "token", sharedOnly: !row.token.includePersonal },
    tokenId: row.token.id,
    includePersonal: row.token.includePersonal,
  };
}

/** Every AI token of a person: deactivated, signed out everywhere, or a new password. */
export async function deleteUserAiTokens(userId: string): Promise<number> {
  const gone = await db.delete(aiAccessTokens).where(eq(aiAccessTokens.userId, userId)).returning({ id: aiAccessTokens.id });
  return gone.length;
}

export interface AiTokenView {
  id: string;
  name: string;
  hint: string;
  includePersonal: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  expired: boolean;
}

/** The caller's own tokens, oldest first (never another person's, whatever the role). */
export async function listOwnAiTokens(auth: AuthContext): Promise<AiTokenView[]> {
  const rows = await db
    .select()
    .from(aiAccessTokens)
    .where(and(eq(aiAccessTokens.userId, auth.user.id), eq(aiAccessTokens.householdId, auth.user.householdId)))
    .orderBy(asc(aiAccessTokens.createdAt));
  const now = Date.now();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    hint: r.hint,
    includePersonal: r.includePersonal,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    expired: r.expiresAt.getTime() <= now,
  }));
}
