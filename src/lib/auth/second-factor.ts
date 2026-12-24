import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import type { RecoveryCode } from "@/lib/db/schema/types";
import { decryptString } from "@/lib/crypto";
import { consumeRecoveryCode, totpSecretAad, verifyTotp } from "./totp";

/** Shown when the stored secret can't be opened: the server's encryption key isn't the one it was saved under. */
export const TOTP_UNREADABLE = "This server can't check authenticator codes: its encryption key has changed since you set them up. Use one of your recovery codes.";

/** An authenticator code spent, or not; `unreadable` when there is no telling, which no code can change. */
export async function spendAuthenticatorCode(
  user: Pick<typeof users.$inferSelect, "id" | "totpSecretEncrypted" | "totpLastStep">,
  code: string,
): Promise<"spent" | "wrong" | "unreadable"> {
  if (!user.totpSecretEncrypted) return "wrong";
  let secret: string;
  try {
    secret = decryptString(user.totpSecretEncrypted, totpSecretAad(user.id));
  } catch {
    return "unreadable";
  }
  const step = verifyTotp(secret, code, { lastUsedStep: user.totpLastStep });
  return step !== null && (await spendTotpStep(user.id, step)) ? "spent" : "wrong";
}

/**
 * Spending a second-factor code is one conditional update, so two requests with the same code can't
 * both pass: the authenticator's time step only moves forward, and a recovery code is marked used only
 * if the stored list is still the one it was found unused in.
 */
export async function spendTotpStep(userId: string, step: number): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ totpLastStep: step })
    .where(and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id });
  return rows.length === 1;
}

export async function spendRecoveryCode(userId: string, stored: RecoveryCode[], code: string): Promise<boolean> {
  const updated = consumeRecoveryCode(stored, code);
  if (!updated) return false;
  const rows = await db
    .update(users)
    .set({ totpRecoveryCodes: updated })
    .where(and(eq(users.id, userId), sql`${users.totpRecoveryCodes} = ${JSON.stringify(stored)}::jsonb`))
    .returning({ id: users.id });
  return rows.length === 1;
}
