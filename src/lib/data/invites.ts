import "server-only";
import { and, desc, eq, gt, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "@/lib/auth/access";
import { inviteIsOpen } from "@/lib/auth/members";
import { db } from "@/lib/db";
import { households, inviteTokens, users } from "@/lib/db/schema";
import { sha256Hex } from "@/lib/crypto";

export interface InviteView {
  id: string;
  email: string | null;
  role: "owner" | "admin" | "member";
  createdBy: string | null;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  usedBy: string | null;
}

/** Pending invites plus those used in the last 7 days (audit trail). Admin pages only. */
export async function listPendingInvites(auth: AuthContext): Promise<InviteView[]> {
  const creator = alias(users, "creator");
  const joiner = alias(users, "joiner");
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  return db
    .select({
      id: inviteTokens.id,
      email: inviteTokens.email,
      role: inviteTokens.role,
      createdBy: creator.displayName,
      createdAt: inviteTokens.createdAt,
      expiresAt: inviteTokens.expiresAt,
      usedAt: inviteTokens.usedAt,
      usedBy: joiner.displayName,
    })
    .from(inviteTokens)
    .leftJoin(creator, eq(creator.id, inviteTokens.createdByUserId))
    .leftJoin(joiner, eq(joiner.id, inviteTokens.usedByUserId))
    .where(
      and(
        eq(inviteTokens.householdId, auth.user.householdId),
        or(inviteIsOpen(db), gt(inviteTokens.usedAt, weekAgo)),
      ),
    )
    .orderBy(desc(inviteTokens.createdAt));
}

/** Public invite page: resolve a raw token to a still-valid invite (never reveals why it failed). */
export async function resolveInvite(token: string) {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
  const [row] = await db
    .select({
      id: inviteTokens.id,
      email: inviteTokens.email,
      role: inviteTokens.role,
      expiresAt: inviteTokens.expiresAt,
      householdName: households.name,
      inviter: users.displayName,
    })
    .from(inviteTokens)
    .innerJoin(households, eq(households.id, inviteTokens.householdId))
    .leftJoin(users, eq(users.id, inviteTokens.createdByUserId))
    .where(and(eq(inviteTokens.tokenHash, sha256Hex(token)), inviteIsOpen(db)))
    .limit(1);
  return row ?? null;
}
