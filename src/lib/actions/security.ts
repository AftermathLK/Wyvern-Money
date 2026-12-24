"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { z } from "zod";
import { AuthorizationError, requireRole, requireSession } from "@/lib/auth/dal";
import { hashPassword, validatePasswordStrength } from "@/lib/auth/password";
import { confirmPasswordAndCode } from "@/lib/auth/reauth";
import { deleteSession, deleteUserSessions } from "@/lib/auth/session";
import { deleteUserAiTokens } from "@/lib/mcp/auth";
import {
  buildOtpauthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  totpSecretAad,
  verifyTotp,
} from "@/lib/auth/totp";
import { TRUSTED_PROXY_SETTING } from "@/lib/auth/trusted-proxy";
import { TotpSetups } from "@/lib/auth/totp-setup";
import { encryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { households, sessions, systemSettings, users } from "@/lib/db/schema";
import { trustedProxyEnv } from "@/lib/env";
import { identityHeaderProblem } from "@/lib/auth/proxy-header";
import { sharesAreValid } from "@/lib/money";
import { runAction, UserFacingError } from "./result";

async function loadMe(userId: string) {
  const me = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!me) throw new AuthorizationError();
  return me;
}

// One per process (kept across dev reloads like the db client).
const g = globalThis as typeof globalThis & { __wyvernTotpSetups?: TotpSetups };
const setups = (g.__wyvernTotpSetups ??= new TotpSetups());
/** Someone signed in by the household's proxy has no session of their own here. */
const setupSession = (auth: { sessionId: string | null }) => auth.sessionId ?? "proxy";

/**
 * Step 1: the password, then a new secret and its QR code. Turning 2FA on signs the person's other devices out, so someone at
 * a browser left open could otherwise put their own phone on the account and lock its person out. Nothing is stored yet.
 */
export async function beginTotpSetupAction(input: { password: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    if ((await loadMe(auth.user.id)).totpEnabled) throw new UserFacingError("Two-factor authentication is already enabled.");
    const me = await confirmPasswordAndCode(auth.user.id, z.object({ password: z.string().min(1).max(256) }).parse(input));
    const secret = generateTotpSecret();
    setups.start(me.id, setupSession(auth), secret);
    const uri = buildOtpauthUri(secret, me.email);
    const qrDataUrl = await QRCode.toDataURL(uri, { margin: 1, width: 220, errorCorrectionLevel: "M" });
    return { secret, uri, qrDataUrl };
  });
}

/** Step 2: confirm a code, enable 2FA, and return one-time-visible recovery codes. */
export async function confirmTotpSetupAction(code: string) {
  return runAction(async () => {
    const auth = await requireSession();
    const typed = z.string().max(20).parse(code);
    const me = await loadMe(auth.user.id);
    if (me.totpEnabled) throw new UserFacingError("Two-factor authentication is already enabled.");
    // Nothing is awaited between reading the setup and counting a wrong code, so parallel guesses are counted one by one.
    const secret = setups.secretFor(me.id, setupSession(auth));
    if (!secret) throw new UserFacingError("This setup has run out. Start again with your password.");
    const step = verifyTotp(secret, typed);
    if (step === null) {
      throw new UserFacingError(
        setups.wrongCode(me.id) ? "That code didn't match. Check your device clock and try again." : "Too many codes that didn't match. Start again with your password.",
      );
    }
    setups.finish(me.id);
    const { plain, hashed } = generateRecoveryCodes();
    const [on] = await db
      .update(users)
      .set({ totpEnabled: true, totpSecretEncrypted: encryptString(secret, totpSecretAad(me.id)), totpLastStep: step, totpRecoveryCodes: hashed })
      .where(and(eq(users.id, me.id), eq(users.totpEnabled, false)))
      .returning({ id: users.id });
    if (!on) throw new UserFacingError("Two-factor authentication is already enabled.");
    // Sessions signed in without a code end: from now on every device has passed it.
    await deleteUserSessions(me.id, auth.sessionId);
    revalidatePath("/settings");
    return { recoveryCodes: plain };
  });
}

const reauthSchema = z.object({ password: z.string().min(1), code: z.string().trim().min(6) });

/** Password and a current code; wrong tries count toward the sign-in lockout (`confirmPasswordAndCode`). */
const assertPasswordAndSecondFactor = (userId: string, input: z.infer<typeof reauthSchema>) => confirmPasswordAndCode(userId, input);

export async function disableTotpAction(input: { password: string; code: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    await assertPasswordAndSecondFactor(auth.user.id, reauthSchema.parse(input));
    await db
      .update(users)
      .set({ totpEnabled: false, totpSecretEncrypted: null, totpLastStep: null, totpRecoveryCodes: [] })
      .where(eq(users.id, auth.user.id));
    // Turning protection off is a change that matters: other devices sign in again.
    await deleteUserSessions(auth.user.id, auth.sessionId);
    revalidatePath("/settings");
    return null;
  });
}

export async function regenerateRecoveryCodesAction(input: { password: string; code: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const me = await assertPasswordAndSecondFactor(auth.user.id, reauthSchema.parse(input));
    if (!me.totpEnabled) throw new UserFacingError("Enable two-factor authentication first.");
    const { plain, hashed } = generateRecoveryCodes();
    await db.update(users).set({ totpRecoveryCodes: hashed }).where(eq(users.id, me.id));
    revalidatePath("/settings");
    return { recoveryCodes: plain };
  });
}

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(1),
    confirmPassword: z.string(),
    code: z.string().trim().max(64).optional(),
  })
  .refine((d) => d.newPassword === d.confirmPassword, { message: "Passwords do not match", path: ["confirmPassword"] });

export async function changePasswordAction(input: z.infer<typeof changePasswordSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = changePasswordSchema.parse(input);
    // With 2FA on, a current code too: a borrowed session plus a known password must not lock the person out.
    const me = await confirmPasswordAndCode(auth.user.id, { password: d.currentPassword, code: d.code }, { wrongPassword: "Current password is incorrect." });
    const problems = validatePasswordStrength(d.newPassword, { email: me.email, name: me.displayName });
    if (problems.length) throw new UserFacingError(problems.join(" "));
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(d.newPassword), passwordChangedAt: new Date() })
      .where(eq(users.id, me.id));
    // Sign out every other device, and revoke AI tokens (one made by whoever knew the old password).
    await deleteUserSessions(me.id, auth.sessionId);
    await deleteUserAiTokens(me.id);
    revalidatePath("/settings");
    return null;
  });
}

export async function revokeSessionAction(sessionId: string) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(sessionId);
    const row = await db.query.sessions.findFirst({ where: and(eq(sessions.id, id), eq(sessions.userId, auth.user.id)) });
    if (!row) throw new AuthorizationError();
    await deleteSession(row.id);
    revalidatePath("/settings");
    return null;
  });
}

/**
 * Signs out the person's other devices. Their AI access tokens stay (each is listed under Data & backup with its own
 * Revoke): a token is made only with the password and a code, which a borrowed session doesn't have, and a password
 * change revokes every one.
 */
export async function revokeOtherSessionsAction() {
  return runAction(async () => {
    const auth = await requireSession();
    await deleteUserSessions(auth.user.id, auth.sessionId);
    revalidatePath("/settings");
    return null;
  });
}

export async function updateProfileAction(input: { displayName: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const displayName = z.string().trim().min(1).max(60).parse(input.displayName);
    await db.update(users).set({ displayName }).where(eq(users.id, auth.user.id));
    revalidatePath("/", "layout");
    return null;
  });
}

const proxySwitchSchema = z.object({ enabled: z.boolean(), password: z.string().max(256).optional(), code: z.string().trim().max(20).optional() });

/**
 * Owner only: header sign-in decides who anyone in the household is, the owner included, so switching it on takes the password
 * (and a code with 2FA on). Switching it off closes a door and takes neither.
 */
export async function setTrustedProxyEnabledAction(input: z.input<typeof proxySwitchSchema>) {
  return runAction(async () => {
    const auth = await requireRole(["owner"]);
    const { enabled, password, code } = proxySwitchSchema.parse(input);
    if (enabled && !trustedProxyEnv().secret) {
      throw new UserFacingError("Set TRUSTED_PROXY_SECRET (16+ characters) in the server environment first.");
    }
    const headerProblem = identityHeaderProblem(trustedProxyEnv().header);
    if (enabled && headerProblem) throw new UserFacingError(headerProblem);
    if (enabled) await confirmPasswordAndCode(auth.user.id, { password: password ?? "", code });
    await db
      .insert(systemSettings)
      .values({ key: TRUSTED_PROXY_SETTING, value: enabled })
      .onConflictDoUpdate({ target: systemSettings.key, set: { value: enabled, updatedAt: new Date() } });
    revalidatePath("/settings");
    return null;
  });
}

/** Household default expense split ratio (bps per member, must sum to 100%). */
export async function updateHouseholdSplitAction(shares: Record<string, number>) {
  return runAction(async () => {
    const auth = await requireRole(["owner", "admin"]);
    const parsed = z.record(z.uuid(), z.number().int().min(0).max(10000)).parse(shares);
    if (!sharesAreValid(parsed)) throw new UserFacingError("Shares must add up to 100%.");
    const members = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.householdId, auth.user.householdId), inArray(users.id, Object.keys(parsed))));
    if (members.length !== Object.keys(parsed).length) throw new AuthorizationError();
    await db.update(households).set({ defaultSplit: parsed }).where(eq(households.id, auth.user.householdId));
    revalidatePath("/settings");
    revalidatePath("/transactions");
    return null;
  });
}
