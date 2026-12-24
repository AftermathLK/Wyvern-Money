"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, isAdmin, requireActiveAccount, requireSession } from "@/lib/auth/dal";
import { encryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { accounts, valuationSettings } from "@/lib/db/schema";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { MAX_MONTHLY_LIMIT, propertyOf } from "@/lib/property/info";
import { estimatePropertyValue, ValuationError, valuationKeyAad, withProperty } from "@/lib/property/valuation";
import { runAction, UserFacingError } from "./result";

function done() {
  revalidatePath("/accounts");
  revalidatePath("/overview");
  revalidatePath("/settings/household");
}

/**
 * Owner or admin: the household's RentCast API key (`undefined` keeps it, `null` removes it) and
 * the monthly lookup cap. The key is stored encrypted and never sent back to the browser.
 */
export async function saveValuationSettingsAction(input: { apiKey?: string | null; monthlyLimit: number }) {
  return runAction(async () => {
    const auth = await requireSession();
    if (!isAdmin(auth)) throw new AuthorizationError("Only the household owner or an admin can change this.");
    const d = z
      .object({
        apiKey: z.string().trim().min(8, "That doesn't look like an API key.").max(200).nullable().optional(),
        monthlyLimit: z.number().int().min(1).max(MAX_MONTHLY_LIMIT),
      })
      .parse(input);
    const householdId = auth.user.householdId;
    const key = d.apiKey === undefined ? {} : { encryptedApiKey: d.apiKey ? encryptString(d.apiKey, valuationKeyAad(householdId)) : null };
    await db
      .insert(valuationSettings)
      .values({ householdId, monthlyLimit: d.monthlyLimit, updatedByUserId: auth.user.id, ...key })
      .onConflictDoUpdate({
        target: valuationSettings.householdId,
        set: { monthlyLimit: d.monthlyLimit, updatedByUserId: auth.user.id, updatedAt: new Date(), ...key },
      });
    done();
    return null;
  });
}

const PROPERTY_TEXT = { archived: "This account is archived: restore it first.", merged: "This account is merged into another one." };

/** A property's address and whether to re-value it every month (editor of the account). */
export async function savePropertyDetailsAction(input: { accountId: string; address: string; autoValue: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid(), address: z.string().trim().max(300), autoValue: z.boolean() }).parse(input);
    const { account } = await requireActiveAccount(auth, d.accountId, "editor", PROPERTY_TEXT);
    if (account.provider !== "manual" || account.accountClass !== "real_estate") throw new UserFacingError("Only manual real-estate accounts have property details.");
    if (d.autoValue && account.currency !== "USD") throw new UserFacingError(`RentCast values homes in US dollars, and this account is in ${account.currency}.`);
    if (d.autoValue && !d.address) throw new UserFacingError("Add the address to have it valued every month.");
    await db.transaction(async (tx) => {
      // As they are now: an estimate that came in since the page was loaded stays.
      await lockAccounts(tx, [account.id]);
      const [row] = await tx.select({ metadata: accounts.metadata }).from(accounts).where(eq(accounts.id, account.id));
      const prev = propertyOf(row?.metadata);
      // A new address starts over: the old estimate and error were for another place.
      const keep = prev?.address === d.address;
      await tx
        .update(accounts)
        .set({
          metadata: withProperty({
            address: d.address,
            autoValue: d.autoValue,
            last: keep ? (prev?.last ?? null) : null,
            error: keep ? (prev?.error ?? null) : null,
            errorDate: keep ? (prev?.errorDate ?? null) : null,
          }),
          updatedAt: new Date(),
        })
        .where(eq(accounts.id, account.id));
    });
    done();
    return null;
  });
}

/** Look the value up on RentCast now (editor): takes one lookup from the household's monthly cap. */
export async function estimatePropertyValueAction(input: { accountId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid() }).parse(input);
    await requireActiveAccount(auth, d.accountId, "editor", PROPERTY_TEXT);
    try {
      const r = await estimatePropertyValue(db, d.accountId);
      return r.estimate;
    } catch (err) {
      if (err instanceof ValuationError) throw new UserFacingError(err.message);
      throw err;
    } finally {
      // A failure is remembered on the account too.
      done();
    }
  });
}
