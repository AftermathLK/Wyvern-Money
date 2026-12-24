"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/lib/auth/dal";
import { hashPassword, validatePasswordStrength } from "@/lib/auth/password";
import { deleteUserSessions } from "@/lib/auth/session";
import { deleteUserAiTokens } from "@/lib/mcp/auth";
import { db } from "@/lib/db";
import { notifications, users } from "@/lib/db/schema";
import { HOUSEHOLD_CURRENCIES, type HouseholdCurrency } from "@/lib/currencies";
import { changeHouseholdCurrency } from "@/lib/finance/household-currency";
import { createHouseholdMember, revokeInvitesOf } from "@/lib/auth/members";
import { PAPERLESS_ADDRESSES_MAX, paperlessServer } from "@/lib/paperless/address";
import { allowPaperlessServer, forbidPaperlessServer } from "@/lib/paperless/allowed";
import { normalizeBaseUrl, PaperlessError } from "@/lib/paperless/client";
import { runAction, UserFacingError } from "./result";

const addMemberSchema = z.object({
  email: z.email("Enter a valid email").transform((v) => v.trim().toLowerCase()),
  displayName: z.string().trim().min(1, "Name is required").max(60),
  role: z.enum(["admin", "member"]),
  password: z.string().min(1, "Set an initial password"),
});

/**
 * Owner/admin: add a household member with an initial password (they change it in Settings).
 * The new member gets personal categories and editor access to every currently shared account —
 * never to anyone's personal accounts.
 */
export async function addMemberAction(input: z.input<typeof addMemberSchema>) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const d = addMemberSchema.parse(input);
    if (d.role === "admin" && auth.user.role !== "owner") throw new AuthorizationError("Only the owner can add admins.");
    const problems = validatePasswordStrength(d.password, { email: d.email, name: d.displayName });
    if (problems.length) throw new UserFacingError(problems.join(" "));
    const existing = await db.query.users.findFirst({ where: eq(users.email, d.email) });
    if (existing) throw new UserFacingError("A user with that email already exists.");
    const passwordHash = await hashPassword(d.password);

    await db.transaction((tx) =>
      createHouseholdMember(tx, { householdId: auth.user.householdId, email: d.email, displayName: d.displayName, role: d.role, passwordHash }),
    );
    revalidatePath("/settings/household");
    return null;
  });
}

/**
 * Owner/admin: the currency totals are in. Accounts kept by hand follow it, everyone's; nothing is converted. How many that
 * were isn't said: some are other members' private ones.
 */
export async function setHouseholdCurrencyAction(input: { currency: HouseholdCurrency }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const { currency } = z.object({ currency: z.enum(HOUSEHOLD_CURRENCIES) }).parse(input);
    await db.transaction((tx) => changeHouseholdCurrency(tx, auth.user.householdId, currency));
    revalidatePath("/", "layout");
    return null;
  });
}

/** Owner/admin: a Paperless server any member may link. Nothing is sent to it here. */
export async function allowPaperlessAddressAction(input: { address: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const { address } = z.object({ address: z.string().trim().min(1, "Enter the address.").max(300) }).parse(input);
    let server: string;
    try {
      server = paperlessServer(normalizeBaseUrl(address));
    } catch (err) {
      throw err instanceof PaperlessError ? new UserFacingError(err.message) : err;
    }
    if (!(await db.transaction((tx) => allowPaperlessServer(tx, auth.user.householdId, server)))) {
      throw new UserFacingError(`${PAPERLESS_ADDRESSES_MAX} addresses are allowed already. Remove one first.`);
    }
    revalidatePath("/settings/household");
    return { address: server };
  });
}

/** Owner/admin: members' links to that server stop working; an owner's or admin's own goes on. */
export async function removePaperlessAddressAction(input: { address: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const { address } = z.object({ address: z.string().max(300) }).parse(input);
    await db.transaction((tx) => forbidPaperlessServer(tx, auth.user.householdId, address));
    revalidatePath("/settings/household");
    return null;
  });
}

/** Owner-only: promote/demote between admin and member. */
export async function setMemberRoleAction(input: { userId: string; role: "admin" | "member" }) {
  return runAction(async () => {
    const auth = await requireRole(["owner"]);
    const d = z.object({ userId: z.uuid(), role: z.enum(["admin", "member"]) }).parse(input);
    const target = await db.query.users.findFirst({
      where: and(eq(users.id, d.userId), eq(users.householdId, auth.user.householdId)),
    });
    if (!target) throw new AuthorizationError();
    if (target.role === "owner") throw new UserFacingError("The owner's role can't be changed.");
    await db.transaction(async (tx) => {
      await tx.update(users).set({ role: d.role, updatedAt: new Date() }).where(eq(users.id, target.id));
      if (d.role === "member") await revokeInvitesOf(tx, target.id);
    });
    revalidatePath("/settings/household");
    return null;
  });
}

/**
 * Owner/admin: deactivate (signs out everywhere, revokes their AI tokens and unused invite links, and nothing more reaches their devices) or reactivate
 * a member. Never the owner or yourself.
 */
export async function setMemberActiveAction(input: { userId: string; active: boolean }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const d = z.object({ userId: z.uuid(), active: z.boolean() }).parse(input);
    if (d.userId === auth.user.id) throw new UserFacingError("You can't deactivate yourself.");
    const target = await db.query.users.findFirst({
      where: and(eq(users.id, d.userId), eq(users.householdId, auth.user.householdId)),
    });
    if (!target) throw new AuthorizationError();
    if (target.role === "owner") throw new UserFacingError("The owner can't be deactivated.");
    if (target.role === "admin" && auth.user.role !== "owner") throw new AuthorizationError("Only the owner can deactivate admins.");
    await db.update(users).set({ isActive: d.active, updatedAt: new Date() }).where(eq(users.id, target.id));
    if (!d.active) {
      await revokeInvitesOf(db, target.id);
      await deleteUserSessions(target.id);
      await deleteUserAiTokens(target.id);
      // Held back for their quiet hours: never sent now.
      await db.update(notifications).set({ pushPending: false }).where(and(eq(notifications.userId, target.id), eq(notifications.pushPending, true)));
    }
    revalidatePath("/settings/household");
    return null;
  });
}

/**
 * Owner/admin: end every session of a member (lost phone, shared computer) and revoke their AI tokens (a
 * token may sit on that computer). Never the owner's, unless you are the owner.
 */
export async function signOutMemberEverywhereAction(input: { userId: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const userId = z.uuid().parse(input.userId);
    if (userId === auth.user.id) throw new UserFacingError("Use “Sign out other devices” for your own sessions.");
    const target = await db.query.users.findFirst({ where: and(eq(users.id, userId), eq(users.householdId, auth.user.householdId)) });
    if (!target) throw new AuthorizationError();
    if (target.role === "owner") throw new AuthorizationError("Only the owner can sign the owner out.");
    if (target.role === "admin" && auth.user.role !== "owner") throw new AuthorizationError("Only the owner can sign out admins.");
    await deleteUserSessions(target.id);
    await deleteUserAiTokens(target.id);
    return null;
  });
}
