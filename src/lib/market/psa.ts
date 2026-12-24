/**
 * PSA's cert lookup (PSA's public API, with the household's own key: PSA gives one free with a PSA account, good for
 * 100 lookups a day). Only the cert number is sent. The key is stored encrypted (`collection_settings`, AAD
 * `psa-token:<householdId>`) and never sent back to a browser. Every lookup first takes one from the household's daily
 * count (UTC days, as PSA counts); a lookup that never reached PSA gives it back. Answers are checked with zod; errors are
 * kinds, never PSA's own text.
 */
import { eq, sql } from "drizzle-orm";
import { decryptString } from "@/lib/crypto";
import { db } from "@/lib/db";
import { collectionSettings } from "@/lib/db/schema";
import { psaAnswerSchema, psaCertDetails, type CertDetails } from "@/lib/finance/card-scan";

export const PSA_CERT_URL = "https://api.psacard.com/publicapi/cert/GetByCertNumber/";
export const PSA_DAILY_LIMIT = 100;
export const psaTokenAad = (householdId: string) => `psa-token:${householdId}`;
const TIMEOUT_MS = 15_000;

export type PsaErrorKind = "no_key" | "used_up" | "key" | "not_found" | "invalid" | "network" | "answer";
export const PSA_ERROR_TEXT: Record<PsaErrorKind, string> = {
  no_key: "Add the household's PSA key in Settings → Household first (an owner or admin can).",
  used_up: `The household's ${PSA_DAILY_LIMIT} PSA lookups for today are used up. Type the details, or try tomorrow.`,
  key: "PSA turned the key down (or had trouble). Check the key in Settings → Household, or try again later.",
  not_found: "PSA has no cert with that number. Check the number on the label.",
  invalid: "PSA says that isn't a cert number. Check the number on the label.",
  network: "PSA couldn't be reached. Try again later.",
  answer: "PSA answered in a way Wyvern Money doesn't understand.",
};
export class PsaError extends Error {
  constructor(readonly kind: PsaErrorKind) {
    super(PSA_ERROR_TEXT[kind]);
  }
}

const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

/** One lookup at PSA. `token` is the household's key. */
export async function fetchPsaCert(token: string, cert: string, fetchImpl: typeof fetch = fetch): Promise<CertDetails> {
  let res: Response;
  try {
    res = await fetchImpl(PSA_CERT_URL + encodeURIComponent(cert), {
      headers: { Authorization: `bearer ${token}`, Accept: "application/json", "User-Agent": "WyvernMoney/1.0 (self-hosted household finance)" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PsaError("network");
  }
  // PSA: 500 usually means a key it doesn't accept; 204 an empty cert number; 429 the day's limit.
  if (res.status === 429) throw new PsaError("used_up");
  if (res.status === 401 || res.status === 403 || res.status >= 500) throw new PsaError("key");
  if (res.status === 204) throw new PsaError("invalid");
  if (res.status === 404) throw new PsaError("not_found");
  if (!res.ok) throw new PsaError("answer");
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new PsaError("answer");
  }
  const parsed = psaAnswerSchema.safeParse(json);
  if (!parsed.success) throw new PsaError("answer");
  if (parsed.data.IsValidRequest === false) throw new PsaError("invalid");
  const details = psaCertDetails(parsed.data, cert);
  if (!details) throw new PsaError(/no data/i.test(parsed.data.ServerMessage ?? "") || !parsed.data.PSACert ? "not_found" : "answer");
  return details;
}

/** The household's key, decrypted (server only), or null when none is saved or it can't be read. */
export async function loadPsaToken(householdId: string): Promise<string | null> {
  const [row] = await db.select({ token: collectionSettings.encryptedPsaToken }).from(collectionSettings).where(eq(collectionSettings.householdId, householdId));
  if (!row?.token) return null;
  try {
    return decryptString(row.token, psaTokenAad(householdId));
  } catch {
    return null;
  }
}

export interface PsaUsage {
  configured: boolean;
  usedToday: number;
  limit: number;
}

export async function psaUsage(householdId: string, now = new Date()): Promise<PsaUsage> {
  const [row] = await db.select().from(collectionSettings).where(eq(collectionSettings.householdId, householdId));
  return { configured: !!row?.encryptedPsaToken, usedToday: row?.psaDay === utcDay(now) ? row.psaUsed : 0, limit: PSA_DAILY_LIMIT };
}

/** Take one lookup from today's count (atomic); false when today's are used up. */
export async function takePsaLookup(householdId: string, now = new Date()): Promise<boolean> {
  const day = utcDay(now);
  const rows = await db
    .update(collectionSettings)
    .set({
      psaUsed: sql`case when ${collectionSettings.psaDay} = ${day} then ${collectionSettings.psaUsed} + 1 else 1 end`,
      psaDay: day,
    })
    .where(
      sql`${collectionSettings.householdId} = ${householdId} and (${collectionSettings.psaDay} is distinct from ${day} or ${collectionSettings.psaUsed} < ${PSA_DAILY_LIMIT})`,
    )
    .returning({ used: collectionSettings.psaUsed });
  return rows.length > 0;
}

/** Give a lookup back (it never reached PSA). */
export async function givePsaLookupBack(householdId: string, now = new Date()): Promise<void> {
  const day = utcDay(now);
  await db
    .update(collectionSettings)
    .set({ psaUsed: sql`greatest(${collectionSettings.psaUsed} - 1, 0)` })
    .where(sql`${collectionSettings.householdId} = ${householdId} and ${collectionSettings.psaDay} = ${day}`);
}

/**
 * A cert looked up for the household: its key, a lookup from today's count, PSA's answer as the item's fields.
 * Throws `PsaError`.
 */
export async function lookupPsaCert(householdId: string, cert: string, fetchImpl: typeof fetch = fetch): Promise<CertDetails> {
  const token = await loadPsaToken(householdId);
  if (!token) throw new PsaError("no_key");
  if (!(await takePsaLookup(householdId))) throw new PsaError("used_up");
  try {
    return await fetchPsaCert(token, cert, fetchImpl);
  } catch (err) {
    if (err instanceof PsaError && err.kind === "network") await givePsaLookupBack(householdId);
    throw err;
  }
}
