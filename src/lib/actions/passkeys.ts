"use server";

import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { isSafeRedirect } from "@/lib/auth/constants";
import { requireSession } from "@/lib/auth/dal";
import { holdChallenge, requestRelyingParty, takeChallenge } from "@/lib/auth/passkey-challenges";
import { cleanPasskeyName, PASSKEY_NAME_MAX, PASSKEYS_MAX } from "@/lib/auth/passkey-rules";
import { addPasskeyOptions, checkNewPasskey, checkPasskeySignIn, signInOptions } from "@/lib/auth/passkeys";
import { progressiveDelayMs, reserveLoginAttempt, settleLoginAttempt, sleep } from "@/lib/auth/rate-limit";
import { confirmPasswordAndCode } from "@/lib/auth/reauth";
import { createSession, getRequestMeta } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { passkeys, users } from "@/lib/db/schema";
import { notify } from "@/lib/notify/engine";
import { runAction, UserFacingError } from "./result";
import { loggableError } from "@/lib/log-error";

const NOT_HERE = "Passkeys work only on the secure (https) address. Open Wyvern Money there to use one.";
const TOO_LATE = "That took too long. Try again.";

const b64url = z.string().min(1).max(20_000).regex(/^[A-Za-z0-9_-]+$/);
const credentialId = b64url.max(1400);
const extensions = z.record(z.string(), z.unknown()).default({});
const attachment = z.enum(["platform", "cross-platform"]).optional();

/** A browser's answer when making a passkey (`startRegistration`), only the fields the check reads. */
const registrationSchema = z.object({
  id: credentialId,
  rawId: credentialId,
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: b64url,
    attestationObject: b64url,
    authenticatorData: b64url.optional(),
    publicKey: b64url.optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    transports: z.array(z.string().max(20)).max(10).optional(),
  }),
  clientExtensionResults: extensions,
  authenticatorAttachment: attachment,
});

/** A browser's answer when signing in (`startAuthentication`). */
const authenticationSchema = z.object({
  id: credentialId,
  rawId: credentialId,
  type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: b64url,
    authenticatorData: b64url,
    signature: b64url,
    userHandle: b64url.max(200).optional(),
  }),
  clientExtensionResults: extensions,
  authenticatorAttachment: attachment,
});

/* Signing in ---------------------------------------------------------------------------------------- */

/** Step 1 of a passkey sign-in: a challenge for any passkey this address has on the device. */
export async function beginPasskeySignInAction() {
  return runAction(async () => {
    const rp = await requestRelyingParty();
    if (!rp) throw new UserFacingError(NOT_HERE);
    const options = await signInOptions(rp);
    await holdChallenge({ kind: "signin", challenge: options.challenge, rp, userId: null, sessionId: null });
    return options;
  });
}

/**
 * Step 2: the device's signature. A passkey is unlocked with a fingerprint, face or PIN on the device
 * (checked here), so it stands for both the password and the authenticator code. Signed in, it
 * redirects like the password sign-in.
 */
export async function finishPasskeySignInAction(input: { response: unknown; next?: string }) {
  return runAction(async () => {
    const pending = await takeChallenge("signin");
    const rp = await requestRelyingParty();
    if (!pending || !rp || pending.rp.origin !== rp.origin) throw new UserFacingError(TOO_LATE);
    const parsed = authenticationSchema.safeParse(input?.response);
    if (!parsed.success) throw new UserFacingError("The device's answer couldn't be read. Try again.");
    const response = parsed.data as AuthenticationResponseJSON;

    const [row] = await db
      .select({ passkey: passkeys, user: users })
      .from(passkeys)
      .innerJoin(users, eq(users.id, passkeys.userId))
      .where(eq(passkeys.credentialId, response.id))
      .limit(1);
    const key = row ? `passkey:${row.user.email}` : "passkey:unknown";
    const gate = await reserveLoginAttempt(key, await getRequestMeta());
    if (!gate.allowed) {
      const minutes = Math.ceil(gate.retryAfterSeconds / 60);
      throw new UserFacingError(`Too many failed attempts. Sign-in is locked for about ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    }
    const known = row && row.user.isActive ? row : null;
    const result = known ? await checkPasskeySignIn({ response, challenge: pending.challenge, rp, stored: known.passkey }) : null;
    if (!known || !result) {
      await settleLoginAttempt(gate.attemptId, false, known ? "bad_passkey" : "unknown_passkey");
      await sleep(progressiveDelayMs(gate.failures));
      throw new UserFacingError(
        known
          ? "That passkey didn't check out. Try again, or sign in with your password."
          : "Wyvern Money doesn't know this passkey (it may have been removed). Sign in with your password.",
      );
    }

    await settleLoginAttempt(gate.attemptId, true, "passkey");
    const now = new Date();
    await db.update(passkeys).set({ counter: result.counter, lastUsedAt: now }).where(eq(passkeys.id, known.passkey.id));
    await db.update(users).set({ lastLoginAt: now }).where(eq(users.id, known.user.id));
    await createSession(known.user.id);
    redirect(isSafeRedirect(input?.next) ? input.next! : "/overview");
  });
}

/* Adding, renaming, removing ------------------------------------------------------------------------ */

const addSchema = z.object({ password: z.string().min(1).max(500), code: z.string().trim().max(20).optional() });

/**
 * Step 1 of adding a passkey: the password (and a current code with 2FA on), since a passkey signs in
 * by itself. Then a challenge for a new passkey on this address.
 */
export async function beginPasskeyAddAction(input: { password: string; code?: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const rp = await requestRelyingParty();
    if (!rp) throw new UserFacingError(NOT_HERE);
    const me = await confirmPasswordAndCode(auth.user.id, addSchema.parse(input));
    const existing = await db
      .select({ credentialId: passkeys.credentialId, transports: passkeys.transports, rpId: passkeys.rpId })
      .from(passkeys)
      .where(eq(passkeys.userId, me.id));
    if (existing.length >= PASSKEYS_MAX) throw new UserFacingError(`You have ${PASSKEYS_MAX} passkeys, the most one person may keep. Remove one first.`);
    const options = await addPasskeyOptions({
      user: { id: me.id, email: me.email, displayName: me.displayName },
      rp,
      existing: existing.filter((p) => p.rpId === rp.rpId),
    });
    await holdChallenge({ kind: "register", challenge: options.challenge, rp, userId: me.id, sessionId: auth.sessionId });
    return options;
  });
}

/** Step 2: the device's new passkey, kept under the name typed. */
export async function finishPasskeyAddAction(input: { response: unknown; name: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const pending = await takeChallenge("register");
    const rp = await requestRelyingParty();
    if (!pending || !rp || pending.userId !== auth.user.id || pending.sessionId !== auth.sessionId || pending.rp.origin !== rp.origin) {
      throw new UserFacingError(TOO_LATE);
    }
    const name = cleanPasskeyName(String(input?.name ?? ""));
    if (!name) throw new UserFacingError(`Give the passkey a name of up to ${PASSKEY_NAME_MAX} characters.`);
    const parsed = registrationSchema.safeParse(input?.response);
    if (!parsed.success) throw new UserFacingError("The device's answer couldn't be read. Try again.");
    const made = await checkNewPasskey({ response: parsed.data as RegistrationResponseJSON, challenge: pending.challenge, rp });
    if (!made) throw new UserFacingError("The passkey didn't check out, so it wasn't added. Try again.");

    const added = await db.transaction(async (tx) => {
      const [{ n }] = await tx.select({ n: count() }).from(passkeys).where(eq(passkeys.userId, auth.user.id));
      if (n >= PASSKEYS_MAX) throw new UserFacingError(`You have ${PASSKEYS_MAX} passkeys, the most one person may keep. Remove one first.`);
      const [row] = await tx
        .insert(passkeys)
        .values({
          householdId: auth.user.householdId,
          userId: auth.user.id,
          credentialId: made.credentialId,
          publicKey: made.publicKey,
          counter: made.counter,
          transports: made.transports,
          rpId: rp.rpId,
          name,
          backedUp: made.backedUp,
        })
        .onConflictDoNothing({ target: passkeys.credentialId })
        .returning({ id: passkeys.id });
      return row ?? null;
    });
    if (!added) throw new UserFacingError("That passkey is already added.");

    await notify({
      householdId: auth.user.householdId,
      userIds: [auth.user.id],
      type: "security",
      severity: "info",
      title: "A passkey was added to your account",
      body: `“${name}”, for ${rp.rpId}. If this wasn't you, remove it in Settings and change your password.`,
      url: "/settings",
      dedupeKey: `passkey-added:${added.id}`,
    }).catch((err) => console.error("[passkeys] notice failed", loggableError(err)));
    revalidatePath("/settings");
    return { id: added.id };
  });
}

const renameSchema = z.object({ id: z.uuid(), name: z.string().max(500) });

export async function renamePasskeyAction(input: { id: string; name: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = renameSchema.parse(input);
    const name = cleanPasskeyName(d.name);
    if (!name) throw new UserFacingError(`Give the passkey a name of up to ${PASSKEY_NAME_MAX} characters.`);
    const [row] = await db
      .update(passkeys)
      .set({ name })
      .where(and(eq(passkeys.id, d.id), eq(passkeys.userId, auth.user.id)))
      .returning({ id: passkeys.id });
    if (!row) throw new UserFacingError("Unknown passkey.");
    revalidatePath("/settings");
    return null;
  });
}

/** Removes one of the caller's own passkeys. Its device may still offer it; Wyvern Money no longer accepts it. */
export async function removePasskeyAction(id: string) {
  return runAction(async () => {
    const auth = await requireSession();
    const passkeyId = z.uuid().parse(id);
    const [row] = await db
      .delete(passkeys)
      .where(and(eq(passkeys.id, passkeyId), eq(passkeys.userId, auth.user.id)))
      .returning({ id: passkeys.id, name: passkeys.name, rpId: passkeys.rpId });
    if (!row) throw new UserFacingError("Unknown passkey.");
    await notify({
      householdId: auth.user.householdId,
      userIds: [auth.user.id],
      type: "security",
      severity: "info",
      title: "A passkey was removed from your account",
      body: `“${row.name}”, for ${row.rpId}. It no longer signs in.`,
      url: "/settings",
      dedupeKey: `passkey-removed:${row.id}`,
    }).catch((err) => console.error("[passkeys] notice failed", loggableError(err)));
    revalidatePath("/settings");
    return null;
  });
}
