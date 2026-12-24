"use server";

import { and, eq, isNull } from "drizzle-orm";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/lib/auth/dal";
import { claimInvite, inviteProblem } from "@/lib/auth/members";
import { hashPassword, validatePasswordStrength } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { db } from "@/lib/db";
import { inviteTokens, users } from "@/lib/db/schema";
import { getAppUrl } from "@/lib/env";
import { linkOrigin } from "@/lib/http/origin";
import { notify } from "@/lib/notify/engine";
import { runAction, UserFacingError, type FormState } from "./result";
import { loggableError } from "@/lib/log-error";

const createSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .optional()
    .transform((v) => v || null)
    .pipe(z.email("Enter a valid email or leave it blank").nullable()),
  role: z.enum(["admin", "member"]),
  expiresInHours: z.union([z.literal(24), z.literal(72), z.literal(168)]),
});

/** The origin the admin is using right now (LAN IP, reverse-proxy host …), else APP_URL. */
async function requestOrigin(): Promise<string> {
  const h = await headers();
  return linkOrigin({ host: h.get("host"), forwardedHost: h.get("x-forwarded-host"), forwardedProto: h.get("x-forwarded-proto") }, getAppUrl());
}

/**
 * Owner/admin: create a single-use, expiring invite link. Only the SHA-256 of the token is stored;
 * the link is shown once. Only the owner may invite admins.
 */
export async function createInviteAction(input: z.input<typeof createSchema>) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const d = createSchema.parse(input);
    if (d.role === "admin" && auth.user.role !== "owner") throw new AuthorizationError("Only the owner can invite admins.");
    if (d.email) {
      const existing = await db.query.users.findFirst({ where: eq(users.email, d.email), columns: { id: true } });
      if (existing) throw new UserFacingError("Someone with that email already has an account.");
    }
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + d.expiresInHours * 60 * 60 * 1000);
    await db.insert(inviteTokens).values({
      householdId: auth.user.householdId,
      tokenHash: sha256Hex(token),
      email: d.email,
      role: d.role,
      createdByUserId: auth.user.id,
      expiresAt,
    });
    revalidatePath("/settings/household");
    return { url: `${await requestOrigin()}/invite/${token}`, expiresAt };
  });
}

export async function revokeInviteAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    await db
      .delete(inviteTokens)
      .where(and(eq(inviteTokens.id, z.uuid().parse(input.id)), eq(inviteTokens.householdId, auth.user.householdId), isNull(inviteTokens.usedAt)));
    revalidatePath("/settings/household");
    return null;
  });
}

const acceptSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/),
    displayName: z.string().trim().min(1, "Name is required").max(60),
    email: z.email("Enter a valid email").transform((v) => v.trim().toLowerCase()),
    password: z.string().min(1, "Choose a password").max(256),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match" });

/** Public (token-authenticated): create the account, burn the invite, sign in. */
export async function acceptInviteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const raw = Object.fromEntries(formData) as Record<string, string>;
  const values = { displayName: raw.displayName ?? "", email: raw.email ?? "" };
  const parsed = acceptSchema.safeParse(raw);
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors, values };
  const d = parsed.data;
  const strength = validatePasswordStrength(d.password, { email: d.email, name: d.displayName });
  if (strength.length) return { fieldErrors: { password: strength }, values };
  const tokenHash = sha256Hex(d.token);
  const problem = await inviteProblem(db, tokenHash);
  if (problem) return { error: problem, values };
  const passwordHash = await hashPassword(d.password);

  const result = await db.transaction((tx) =>
    claimInvite(tx, { tokenHash, email: d.email, displayName: d.displayName, passwordHash }),
  );

  if ("error" in result) return { error: result.error, values };
  await notify({
    householdId: result.householdId,
    userIds: result.adminIds,
    type: "security",
    severity: "info",
    title: `${result.user.displayName} joined the household`,
    body: `${result.user.email} accepted an invite as ${result.user.role}.`,
    url: "/settings/household",
    dedupeKey: `member-joined:${result.user.id}`,
  }).catch((err) => console.error("[invite] join notification failed", loggableError(err)));
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, result.user.id));
  await createSession(result.user.id);
  redirect("/overview");
}
