import { asc, count, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { aiAccessTokens, households, passkeys, sessions, users } from "@/lib/db/schema";
import { hashPassword, validatePasswordStrength } from "./password";
import { forgetFailedTries } from "./rate-limit";

/**
 * A new password for someone who can't sign in any more, set by whoever runs the server (`scripts/reset-password.ts`, in the
 * container). Never reachable from the app: no action or route calls it, and nobody in the household gets it, the owner
 * included. Cron-safe.
 */
export interface ResetPerson {
  id: string;
  householdId: string;
  household: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  twoFactor: boolean;
  passkeys: number;
}

export async function peopleToReset(q: DbOrTx): Promise<ResetPerson[]> {
  const [people, keys] = await Promise.all([
    q
      .select({
        id: users.id,
        householdId: users.householdId,
        household: households.name,
        name: users.displayName,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        twoFactor: users.totpEnabled,
      })
      .from(users)
      .innerJoin(households, eq(households.id, users.householdId))
      .orderBy(asc(households.createdAt), asc(users.createdAt), asc(users.id)),
    q.select({ userId: passkeys.userId, n: count() }).from(passkeys).groupBy(passkeys.userId),
  ]);
  const byUser = new Map(keys.map((k) => [k.userId, k.n]));
  return people.map((p) => ({ ...p, passkeys: byUser.get(p.id) ?? 0 }));
}

/** The person meant by a number in the printed list, or by their email in any capitals. */
export function pickPerson<P extends Pick<ResetPerson, "email">>(people: P[], typed: string): P | null {
  const said = typed.trim().toLowerCase();
  if (/^\d{1,4}$/.test(said)) return people[Number(said) - 1] ?? null;
  return people.find((p) => p.email.toLowerCase() === said) ?? null;
}

export interface ResetResult {
  sessions: number;
  aiTokens: number;
  twoFactorOff: boolean;
}

/**
 * The password, and what a password change does besides: every session and AI token of theirs ends. Their wrong tries are
 * forgotten, so the new password works at once. Two-factor sign-in stays on unless `turnOffTwoFactor`; passkeys stay.
 */
export async function setForgottenPassword(q: DbOrTx, userId: string, password: string, { turnOffTwoFactor = false } = {}): Promise<ResetResult> {
  const passwordHash = await hashPassword(password);
  return q.transaction(async (tx) => {
    const [me] = await tx
      .select({ email: users.email, name: users.displayName, twoFactor: users.totpEnabled })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!me) throw new Error("That person isn't here any more.");
    const problems = validatePasswordStrength(password, me);
    if (problems.length) throw new Error(problems.join(" "));
    const twoFactorOff = turnOffTwoFactor && me.twoFactor;
    await tx
      .update(users)
      .set({
        passwordHash,
        passwordChangedAt: new Date(),
        ...(twoFactorOff ? { totpEnabled: false, totpSecretEncrypted: null, totpLastStep: null, totpRecoveryCodes: [] } : {}),
      })
      .where(eq(users.id, userId));
    const ended = await tx.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
    const revoked = await tx.delete(aiAccessTokens).where(eq(aiAccessTokens.userId, userId)).returning({ id: aiAccessTokens.id });
    await forgetFailedTries(tx, me.email);
    return { sessions: ended.length, aiTokens: revoked.length, twoFactorOff };
  });
}
