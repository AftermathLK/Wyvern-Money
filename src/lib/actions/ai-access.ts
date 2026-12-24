"use server";

import { and, count, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { isoDateOf } from "@/lib/dates";
import { confirmPasswordAndCode } from "@/lib/auth/reauth";
import { db } from "@/lib/db";
import { aiAccessTokens } from "@/lib/db/schema";
import { AI_TOKEN_DAYS, AI_TOKEN_NAME_MAX, AI_TOKENS_MAX, cleanTokenName } from "@/lib/mcp/rules";
import { newAccessToken } from "@/lib/mcp/token";
import { notify } from "@/lib/notify/engine";
import { runAction, UserFacingError } from "./result";
import { loggableError } from "@/lib/log-error";

const PAGE = "/settings/data";

const createSchema = z.object({
  name: z.string().max(500),
  days: z.union(AI_TOKEN_DAYS.map((d) => z.literal(d))),
  includePersonal: z.boolean(),
  password: z.string().min(1, "Enter your password.").max(1000),
  code: z.string().max(20).optional(),
});

/**
 * Makes a read-only AI access token for the caller, after their password (and a current code with 2FA
 * on). The token itself is returned once and never stored: only its hash is.
 */
export async function createAiTokenAction(input: z.input<typeof createSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = createSchema.parse(input);
    const name = cleanTokenName(d.name);
    if (!name) throw new UserFacingError(`Give the token a name of up to ${AI_TOKEN_NAME_MAX} characters.`);
    await confirmPasswordAndCode(auth.user.id, { password: d.password, code: d.code });

    const made = newAccessToken();
    const expiresAt = new Date(Date.now() + d.days * 86_400_000);
    const row = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from users where id = ${auth.user.id} for update`);
      const [{ n }] = await tx.select({ n: count() }).from(aiAccessTokens).where(eq(aiAccessTokens.userId, auth.user.id));
      if (n >= AI_TOKENS_MAX) throw new UserFacingError(`You have ${AI_TOKENS_MAX} tokens, the most one person may keep. Revoke one first.`);
      const [r] = await tx
        .insert(aiAccessTokens)
        .values({
          householdId: auth.user.householdId,
          userId: auth.user.id,
          name,
          tokenHash: made.hash,
          hint: made.hint,
          includePersonal: d.includePersonal,
          expiresAt,
        })
        .returning({ id: aiAccessTokens.id });
      return r;
    });

    await notify({
      householdId: auth.user.householdId,
      userIds: [auth.user.id],
      type: "security",
      severity: "info",
      title: "An AI access token was made",
      body: `“${name}” reads ${d.includePersonal ? "your personal accounts and the shared ones" : "the shared accounts"} until ${isoDateOf(expiresAt, (await getHousehold(auth.user.householdId)).timezone)}. If this wasn't you, revoke it in Settings → Data & backup and change your password.`,
      url: PAGE,
      dedupeKey: `ai-token-added:${row.id}`,
    }).catch((err) => console.error("[ai-access] notice failed", loggableError(err)));
    revalidatePath(PAGE);
    return { id: row.id, token: made.token };
  });
}

/** Revokes (deletes) one of the caller's own tokens: the next request with it is refused. */
export async function revokeAiTokenAction(id: string) {
  return runAction(async () => {
    const auth = await requireSession();
    const tokenId = z.uuid().parse(id);
    const [row] = await db
      .delete(aiAccessTokens)
      .where(and(eq(aiAccessTokens.id, tokenId), eq(aiAccessTokens.userId, auth.user.id)))
      .returning({ id: aiAccessTokens.id, name: aiAccessTokens.name, expiresAt: aiAccessTokens.expiresAt });
    if (!row) throw new UserFacingError("Unknown token.");
    if (row.expiresAt.getTime() > Date.now()) {
      await notify({
        householdId: auth.user.householdId,
        userIds: [auth.user.id],
        type: "security",
        severity: "info",
        title: "An AI access token was revoked",
        body: `“${row.name}” no longer reads anything.`,
        url: PAGE,
        dedupeKey: `ai-token-revoked:${row.id}`,
      }).catch((err) => console.error("[ai-access] notice failed", loggableError(err)));
    }
    revalidatePath(PAGE);
    return null;
  });
}
