"use server";

import { eq, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isSafeRedirect } from "@/lib/auth/constants";
import { getAuth, getPendingMfaSession } from "@/lib/auth/dal";
import { hashPassword, needsRehash, validatePasswordStrength, verifyPassword } from "@/lib/auth/password";
import { progressiveDelayMs, reserveLoginAttempt, settleLoginAttempt, sleep } from "@/lib/auth/rate-limit";
import { spendAuthenticatorCode, spendRecoveryCode, TOTP_UNREADABLE } from "@/lib/auth/second-factor";
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  getRequestMeta,
} from "@/lib/auth/session";
import { HOUSEHOLD_CURRENCIES } from "@/lib/currencies";
import { db } from "@/lib/db";
import { households, notificationPreferences, users } from "@/lib/db/schema";
import { createDefaultCategories } from "@/lib/finance/default-categories";
import type { FormState } from "./result";

const AVATAR_COLORS = ["violet", "emerald", "amber", "sky", "rose", "teal"];

function isValidTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const setupSchema = z
  .object({
    householdName: z.string().trim().min(1, "Required").max(80),
    displayName: z.string().trim().min(1, "Required").max(60),
    email: z.email("Enter a valid email").transform((v) => v.trim().toLowerCase()),
    password: z.string().min(1, "Required"),
    confirmPassword: z.string(),
    timezone: z.string().refine(isValidTimezone, "Unknown timezone"),
    currency: z.enum(HOUSEHOLD_CURRENCIES),
  })
  .refine((d) => d.password === d.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match" });

/** First-run: create the household and its owner. Only works while the users table is empty. */
export async function setupHouseholdAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const raw = Object.fromEntries(formData) as Record<string, string>;
  const values = { householdName: raw.householdName ?? "", displayName: raw.displayName ?? "", email: raw.email ?? "", currency: raw.currency ?? "" };
  const parsed = setupSchema.safeParse({ ...raw, timezone: raw.timezone || "UTC", currency: raw.currency || "USD" });
  if (!parsed.success) {
    return { fieldErrors: z.flattenError(parsed.error).fieldErrors, values };
  }
  const d = parsed.data;
  const strength = validatePasswordStrength(d.password, { email: d.email, name: d.displayName });
  if (strength.length) return { fieldErrors: { password: strength }, values };

  // Anyone may send this form, so what costs time (the hash) waits until it can lead somewhere; checked again below.
  const isSetUp = { error: "Wyvern Money is already set up. Sign in instead." };
  if ((await db.select({ id: users.id }).from(users).limit(1)).length) return isSetUp;
  const passwordHash = await hashPassword(d.password);
  const result = await db.transaction(async (tx) => {
    // Serialize concurrent first-run submissions.
    await tx.execute(sql`select pg_advisory_xact_lock(7274630001)`);
    const existing = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing.length) return null;
    const [household] = await tx
      .insert(households)
      .values({ name: d.householdName, timezone: d.timezone, baseCurrency: d.currency })
      .returning();
    const [owner] = await tx
      .insert(users)
      .values({
        householdId: household.id,
        email: d.email,
        displayName: d.displayName,
        role: "owner",
        passwordHash,
        avatarColor: AVATAR_COLORS[0],
        passwordChangedAt: new Date(),
        lastLoginAt: new Date(),
      })
      .returning();
    await tx.update(households).set({ defaultSplit: { [owner.id]: 10000 } }).where(eq(households.id, household.id));
    await createDefaultCategories(tx, household.id, [{ id: owner.id, displayName: owner.displayName }]);
    await tx.insert(notificationPreferences).values({ userId: owner.id, timezone: d.timezone });
    return owner;
  });

  if (!result) return isSetUp;
  await createSession(result.id);
  redirect("/overview");
}

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(3).max(254),
  password: z.string().min(1).max(256),
  next: z.string().optional(),
});

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse(Object.fromEntries(formData));
  const emailValue = String(formData.get("email") ?? "");
  if (!parsed.success) return { error: "Enter your email and password.", values: { email: emailValue } };
  const { email, password, next } = parsed.data;
  const gate = await reserveLoginAttempt(email, await getRequestMeta());
  if (!gate.allowed) {
    const minutes = Math.ceil(gate.retryAfterSeconds / 60);
    return {
      error: `Too many failed attempts. Sign-in is locked for about ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      values: { email },
    };
  }

  const user = await db.query.users.findFirst({ where: eq(users.email, email) });
  const valid = await verifyPassword(password, user?.isActive ? user.passwordHash : null);
  if (!user || !user.isActive || !valid) {
    await settleLoginAttempt(gate.attemptId, false, "bad_credentials");
    await sleep(progressiveDelayMs(gate.failures));
    const remaining = 5 - (gate.failures + 1);
    return {
      error:
        remaining > 0 && remaining <= 2
          ? `Invalid email or password. ${remaining} attempt${remaining === 1 ? "" : "s"} left before a 15-minute lockout.`
          : remaining <= 0
            ? "Invalid email or password. Sign-in is locked for 15 minutes now."
            : "Invalid email or password.",
      values: { email },
    };
  }

  await settleLoginAttempt(gate.attemptId, true, user.totpEnabled ? "password_ok_mfa_pending" : "ok");
  if (user.passwordHash && needsRehash(user.passwordHash)) {
    await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, user.id));
  }
  const target = isSafeRedirect(next) ? next : "/overview";

  if (user.totpEnabled) {
    await createSession(user.id, { mfaPending: true });
    redirect(`/login/2fa?next=${encodeURIComponent(target)}`);
  }

  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  await createSession(user.id);
  redirect(target);
}

const twoFactorSchema = z.object({
  code: z.string().trim().min(6).max(20),
  mode: z.enum(["totp", "recovery"]).default("totp"),
  next: z.string().optional(),
});

export async function verifyTwoFactorAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const pending = await getPendingMfaSession();
  if (!pending) redirect("/login");
  const parsed = twoFactorSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Enter the 6-digit code from your authenticator app." };
  const { code, mode, next } = parsed.data;
  const { user, session } = pending;
  const key = `2fa:${user.email}`;

  const gate = await reserveLoginAttempt(key, await getRequestMeta());
  if (!gate.allowed) {
    await deleteSession(session.id);
    await clearSessionCookie();
    return { error: "Too many invalid codes. Sign in again in 15 minutes." };
  }

  // A code is spent by one conditional update: the same code sent twice at once passes once.
  const checked =
    mode === "recovery" ? ((await spendRecoveryCode(user.id, user.totpRecoveryCodes, code)) ? "spent" : "wrong") : await spendAuthenticatorCode(user, code);

  if (checked !== "spent") {
    await settleLoginAttempt(gate.attemptId, false, `bad_${mode}`);
    await sleep(progressiveDelayMs(gate.failures));
    if (checked === "unreadable") return { error: TOTP_UNREADABLE };
    return { error: mode === "recovery" ? "That recovery code is invalid or already used." : "Invalid or expired code." };
  }

  await settleLoginAttempt(gate.attemptId, true, mode);
  // Rotate: drop the pending session and issue a fresh, fully-authenticated one.
  await deleteSession(session.id);
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  await createSession(user.id);
  redirect(isSafeRedirect(next) ? next : "/overview");
}

export async function cancelTwoFactorAction() {
  const pending = await getPendingMfaSession();
  if (pending) await deleteSession(pending.session.id);
  await clearSessionCookie();
  redirect("/login");
}

export async function logoutAction() {
  const auth = await getAuth();
  if (auth?.sessionId) await deleteSession(auth.sessionId);
  await clearSessionCookie();
  redirect("/login");
}
