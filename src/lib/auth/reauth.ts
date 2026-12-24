import "server-only";
import { eq } from "drizzle-orm";
import { UserFacingError } from "@/lib/actions/result";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { AuthorizationError } from "./access";
import { verifyPassword } from "./password";
import { progressiveDelayMs, reserveLoginAttempt, settleLoginAttempt, sleep } from "./rate-limit";
import { spendAuthenticatorCode, spendRecoveryCode, TOTP_UNREADABLE } from "./second-factor";
import { getRequestMeta } from "./session";

/**
 * Proof for a change that matters, from someone already signed in: the password, and (unless
 * `secondFactor` is false) a current authenticator or recovery code when 2FA is on. Wrong tries count like
 * sign-in tries (key `reauth:<email>`, and the address), so a borrowed session can't guess the password.
 */
export async function confirmPasswordAndCode(
  userId: string,
  input: { password: string; code?: string | null },
  opts: { secondFactor?: boolean; wrongPassword?: string } = {},
) {
  const me = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!me) throw new AuthorizationError();
  if (!me.passwordHash) throw new UserFacingError("This account signs in through the household's single sign-on and has no password here.");
  const key = `reauth:${me.email}`;
  const gate = await reserveLoginAttempt(key, await getRequestMeta());
  if (!gate.allowed) {
    const minutes = Math.ceil(gate.retryAfterSeconds / 60);
    throw new UserFacingError(`Too many wrong tries. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`);
  }
  const refuse = async (reason: string, message: string) => {
    await settleLoginAttempt(gate.attemptId, false, reason);
    await sleep(progressiveDelayMs(gate.failures));
    return new UserFacingError(message);
  };
  if (!(await verifyPassword(input.password, me.passwordHash))) throw await refuse("reauth_password", opts.wrongPassword ?? "Password is incorrect.");

  if ((opts.secondFactor ?? true) && me.totpEnabled && me.totpSecretEncrypted) {
    const code = (input.code ?? "").trim();
    // Spent by one conditional update each: the same code sent twice at once passes once. Recovery codes need no key, so
    // they work on a server whose key changed (that is when 2FA has to be set up again).
    const totp = code ? await spendAuthenticatorCode(me, code) : "wrong";
    const spent = totp === "spent" || (!!code && (await spendRecoveryCode(me.id, me.totpRecoveryCodes, code)));
    if (!spent) throw await refuse("reauth_code", totp === "unreadable" ? TOTP_UNREADABLE : "Invalid authenticator or recovery code.");
  }
  await settleLoginAttempt(gate.attemptId, true, "reauth");
  return me;
}

/**
 * `confirmPasswordAndCode` for a form that shows the refusal itself (the backup routes and the nightly schedule):
 * null when the password, and a code with 2FA on, are right; else the message to show.
 */
export async function confirmBackupPassword(userId: string, input: { password: string; code?: string | null }): Promise<string | null> {
  try {
    await confirmPasswordAndCode(userId, input, { wrongPassword: "Your password is incorrect." });
    return null;
  } catch (err) {
    if (err instanceof UserFacingError) return err.message;
    if (err instanceof AuthorizationError) return "Sign in again.";
    throw err;
  }
}
