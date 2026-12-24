import { and, count, eq, exists, gt, inArray, isNull, or } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db";
import { accounts, inviteTokens, notificationPreferences, users, type UserRole } from "@/lib/db/schema";
import { createPersonalCategories } from "@/lib/finance/default-categories";
import { ensureSharedMembership } from "@/lib/finance/sharing";

export const AVATAR_COLORS = ["violet", "emerald", "amber", "sky", "rose", "teal"];

/**
 * Create a household member inside a transaction: default notification prefs, personal categories
 * and editor access to every currently shared account — never to anyone's personal accounts.
 * Shared by admin-created accounts and accepted invite links.
 */
export async function createHouseholdMember(
  tx: Tx,
  input: { householdId: string; email: string; displayName: string; role: Exclude<UserRole, "owner">; passwordHash: string },
) {
  const [{ n }] = await tx.select({ n: count() }).from(users).where(eq(users.householdId, input.householdId));
  const [user] = await tx
    .insert(users)
    .values({
      householdId: input.householdId,
      email: input.email,
      displayName: input.displayName,
      role: input.role,
      passwordHash: input.passwordHash,
      avatarColor: AVATAR_COLORS[n % AVATAR_COLORS.length],
      passwordChangedAt: new Date(),
    })
    .returning();
  await tx.insert(notificationPreferences).values({ userId: user.id });
  await createPersonalCategories(tx, input.householdId, { id: user.id, displayName: user.displayName }, 100 + n);
  const shared = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.householdId, input.householdId), eq(accounts.visibility, "shared")));
  for (const a of shared) await ensureSharedMembership(tx, a.id, input.householdId);
  return user;
}

const NO_INVITE = "This invite link is no longer valid. Ask for a new one.";
/**
 * Which invites still open something: unused, not expired, and made by somebody who may still invite (an active owner or admin). Else
 * somebody taken out of the household could come back in through a link they had made before.
 */
export const inviteIsOpen = (tx: DbOrTx) =>
  and(
    isNull(inviteTokens.usedAt),
    gt(inviteTokens.expiresAt, new Date()),
    exists(
      tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.id, inviteTokens.createdByUserId),
            eq(users.householdId, inviteTokens.householdId),
            eq(users.isActive, true),
            inArray(users.role, ["owner", "admin"]),
          ),
        ),
    ),
  );

/** The unused links a person made, taken back: when they are deactivated, or no longer an admin. */
export const revokeInvitesOf = (tx: DbOrTx, userId: string) => tx.delete(inviteTokens).where(and(eq(inviteTokens.createdByUserId, userId), isNull(inviteTokens.usedAt)));

/** The invite a link's token opens, locked for whoever claims it. */
async function openInvite(tx: DbOrTx, tokenHash: string, lock: boolean) {
  const q = tx
    .select()
    .from(inviteTokens)
    .where(and(eq(inviteTokens.tokenHash, tokenHash), inviteIsOpen(tx)));
  return (await (lock ? q.for("update") : q)).at(0);
}

/** Why a link can't be used, asked before the slow work of hashing a password for it: anyone may send the form. Null: go on. */
export async function inviteProblem(db: DbOrTx, tokenHash: string): Promise<string | null> {
  return (await openInvite(db, tokenHash, false)) ? null : NO_INVITE;
}

/**
 * An invite link accepted, inside the caller's transaction: the invite is locked and checked first and claimed
 * last, so a second submit waits and finds it used, and a mistyped address leaves it unused for another try.
 * Returns the new member, or the refusal to show.
 */
export async function claimInvite(tx: Tx, input: { tokenHash: string; email: string; displayName: string; passwordHash: string }) {
  // The invite locked and checked first, then claimed: a second submit (or a race) waits and finds it used, and a
  // mistyped email address leaves it unused for another try.
  const invite = await openInvite(tx, input.tokenHash, true);
  if (!invite) return { error: NO_INVITE } as const;
  if (invite.email && invite.email !== input.email) return { error: "This invite was issued for a different email address." } as const;
  const taken = await tx.query.users.findFirst({ where: eq(users.email, input.email), columns: { id: true } });
  if (taken) return { error: "An account with that email already exists. Sign in instead." } as const;
  const claimed = await tx
    .update(inviteTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(inviteTokens.id, invite.id), isNull(inviteTokens.usedAt)))
    .returning({ id: inviteTokens.id });
  if (!claimed.length) return { error: NO_INVITE } as const;
  const user = await createHouseholdMember(tx, {
    householdId: invite.householdId,
    email: input.email,
    displayName: input.displayName,
    role: invite.role === "admin" ? "admin" : "member",
    passwordHash: input.passwordHash,
  });
  await tx.update(inviteTokens).set({ usedByUserId: user.id }).where(eq(inviteTokens.id, invite.id));
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.householdId, invite.householdId), eq(users.isActive, true), or(eq(users.role, "owner"), eq(users.role, "admin"))));
  return { user, householdId: invite.householdId, adminIds: admins.map((a) => a.id) } as const;
}
