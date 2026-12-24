import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptString } from "@/lib/crypto";
import { addDays, todayISO } from "@/lib/dates";
import type { DbOrTx, Tx } from "@/lib/db";
import { accounts, households, valuationSettings } from "@/lib/db/schema";
import { inactiveReason } from "@/lib/finance/account-state";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { decimalToCents } from "@/lib/money";
import { upsertAccountSnapshot } from "@/lib/providers/snapshots";
import { DEFAULT_MONTHLY_LIMIT, propertyOf, REVALUE_AFTER_DAYS, RETRY_AFTER_DAYS, type PropertyEstimate, type PropertyInfo, type ValuationUsage } from "./info";

/**
 * Property value estimates from RentCast (cron-safe). Zillow and Redfin offer no API for this and
 * don't allow automated reading of their pages, so the estimate comes from RentCast's AVM with the
 * household's own API key. Only the address leaves the server. RentCast bills lookups past its free
 * plan instead of refusing them, so every lookup first takes one from the household's monthly cap.
 */

export const RENTCAST_VALUE_URL = "https://api.rentcast.io/v1/avm/value";
export const valuationKeyAad = (householdId: string) => `valuation-api-key:${householdId}`;
const TIMEOUT_MS = 20_000;

export class ValuationError extends Error {
  /** RentCast answered 200, so the lookup counts against its quota. */
  readonly billed: boolean;
  /** This month's cap is used up. */
  readonly capped: boolean;
  constructor(message: string, opts: { billed?: boolean; capped?: boolean } = {}) {
    super(message);
    this.billed = opts.billed ?? false;
    this.capped = opts.capped ?? false;
  }
}

const responseSchema = z.object({
  price: z.number().positive(),
  priceRangeLow: z.number().nonnegative().nullish(),
  priceRangeHigh: z.number().nonnegative().nullish(),
});

/** One AVM lookup. Throws `ValuationError` with a message for the person. */
export async function fetchRentcastValue(apiKey: string, address: string, fetchImpl: typeof fetch = fetch): Promise<Omit<PropertyEstimate, "date">> {
  let res: Response;
  try {
    res = await fetchImpl(`${RENTCAST_VALUE_URL}?${new URLSearchParams({ address })}`, {
      headers: { "X-Api-Key": apiKey, Accept: "application/json" },
      // The key travels in a header that a redirect would carry to wherever it points: RentCast's API answers directly.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ValuationError("Couldn't reach RentCast. Try again later.");
  }
  if (res.status === 401) throw new ValuationError("RentCast didn't accept the API key.");
  if (res.status === 403) throw new ValuationError("RentCast says the API subscription isn't active.");
  if (res.status === 429) throw new ValuationError("RentCast is limiting requests right now. Try again later.");
  if (res.status === 400 || res.status === 404) throw new ValuationError("RentCast couldn't value this address. Check it is “street, city, state ZIP”.");
  if (!res.ok) throw new ValuationError(`RentCast answered with an error (${res.status}). Try again later.`);
  const parsed = responseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new ValuationError("RentCast had no estimate for this address.", { billed: true });
  const toCents = (v: number | null | undefined) => (v === null || v === undefined ? null : decimalToCents(v));
  return { cents: decimalToCents(parsed.data.price), lowCents: toCents(parsed.data.priceRangeLow), highCents: toCents(parsed.data.priceRangeHigh) };
}

export async function valuationUsage(db: DbOrTx, householdId: string, month: string): Promise<ValuationUsage> {
  const row = await db.query.valuationSettings.findFirst({ where: eq(valuationSettings.householdId, householdId) });
  if (!row) return { configured: false, limit: DEFAULT_MONTHLY_LIMIT, used: 0 };
  return { configured: !!row.encryptedApiKey, limit: row.monthlyLimit, used: row.usageMonth === month ? row.usageCount : 0 };
}

/** Take one lookup from this month's cap, atomically; false when it's used up. */
async function takeLookup(db: DbOrTx, householdId: string, month: string): Promise<boolean> {
  const rows = await db.execute(sql`
    update valuation_settings set
      usage_count = case when usage_month = ${month} then usage_count + 1 else 1 end,
      usage_month = ${month},
      updated_at = now()
    where household_id = ${householdId}::uuid
      and (usage_month is distinct from ${month} or usage_count < monthly_limit)
    returning usage_count
  `);
  return rows.length > 0;
}

/** Give a lookup back (RentCast only bills answers with an estimate). */
async function returnLookup(db: DbOrTx, householdId: string, month: string) {
  await db.execute(sql`
    update valuation_settings set usage_count = greatest(usage_count - 1, 0)
    where household_id = ${householdId}::uuid and usage_month = ${month}
  `);
}

export interface ValuationResult {
  accountId: string;
  estimate: PropertyEstimate;
}

/**
 * Value one manual real-estate account now: the estimate becomes its value and today's balance
 * (`source = 'estimate'`). Callers check access; this checks the account is a property with an
 * address and the household has a key and lookups left. A failure is remembered on the account.
 */
export async function estimatePropertyValue(db: DbOrTx, accountId: string, fetchImpl: typeof fetch = fetch): Promise<ValuationResult> {
  const acct = await db.query.accounts.findFirst({ where: eq(accounts.id, accountId) });
  if (!acct || acct.provider !== "manual" || acct.accountClass !== "real_estate") throw new ValuationError("Only manual real-estate accounts can be valued.");
  if (inactiveReason(acct)) throw new ValuationError("This account is archived: restore it to value it.");
  if (acct.currency !== "USD") throw new ValuationError(`RentCast values homes in US dollars, and this account is in ${acct.currency}.`);
  const info = propertyOf(acct.metadata);
  if (!info?.address.trim()) throw new ValuationError("Add the property’s address first.");
  const [settings, household] = await Promise.all([
    db.query.valuationSettings.findFirst({ where: eq(valuationSettings.householdId, acct.householdId) }),
    db.query.households.findFirst({ where: eq(households.id, acct.householdId), columns: { timezone: true } }),
  ]);
  if (!settings?.encryptedApiKey) throw new ValuationError("No RentCast API key is set up yet (Settings → Household).");
  const today = todayISO(household?.timezone);
  const month = today.slice(0, 7);
  if (!(await takeLookup(db, acct.householdId, month))) {
    throw new ValuationError(`This month’s ${settings.monthlyLimit} RentCast lookups are used up. Raise the cap in Settings → Household, or wait for next month.`, {
      capped: true,
    });
  }

  let estimate: PropertyEstimate;
  try {
    const value = await fetchRentcastValue(decryptString(settings.encryptedApiKey, valuationKeyAad(acct.householdId)), info.address.trim(), fetchImpl);
    estimate = { date: today, ...value };
  } catch (err) {
    const message = err instanceof ValuationError ? err.message : "The estimate couldn't be fetched.";
    if (!(err instanceof ValuationError && err.billed)) await returnLookup(db, acct.householdId, month);
    await db.transaction((tx) => changeProperty(tx, acct.id, info.address, { error: message, errorDate: today }));
    throw err instanceof ValuationError ? err : new ValuationError(message);
  }

  await db.transaction(async (tx) => {
    // Archived meanwhile (the lookup took a while): the estimate isn't recorded.
    await lockAccounts(tx, [acct.id]);
    const [now] = await tx.select({ isArchived: accounts.isArchived, mergedIntoId: accounts.mergedIntoId }).from(accounts).where(eq(accounts.id, acct.id));
    if (!now || inactiveReason(now)) throw new ValuationError("This account was archived meanwhile, so the estimate wasn't recorded.");
    if (!(await changeProperty(tx, acct.id, info.address, { last: estimate, error: null, errorDate: null }))) {
      throw new ValuationError("The property's address was changed meanwhile, so the estimate wasn't recorded.");
    }
    await tx
      .update(accounts)
      .set({ currentBalanceCents: estimate.cents, balanceUpdatedAt: new Date(), updatedAt: new Date() })
      .where(eq(accounts.id, acct.id));
    await upsertAccountSnapshot(tx, acct.id, today, estimate.cents, "estimate");
  });
  return { accountId: acct.id, estimate };
}

/** SQL for `accounts.metadata` with its `property` replaced (other keys, e.g. merge hints, kept). */
export function withProperty(property: PropertyInfo) {
  return sql`jsonb_set(${accounts.metadata}, '{property}', ${JSON.stringify(property)}::jsonb)`;
}

/**
 * Change part of a property's details as they are now: a lookup takes up to 20 seconds, and what was saved meanwhile (the
 * monthly switch) stays. False when they are about another address by then, or gone: nothing is written.
 */
export async function changeProperty(tx: Tx, accountId: string, address: string, patch: Partial<Omit<PropertyInfo, "address">>): Promise<boolean> {
  await lockAccounts(tx, [accountId]);
  const [row] = await tx.select({ metadata: accounts.metadata }).from(accounts).where(eq(accounts.id, accountId));
  const now = propertyOf(row?.metadata);
  if (!now || now.address.trim() !== address.trim()) return false;
  await tx.update(accounts).set({ metadata: withProperty({ ...now, ...patch }), updatedAt: new Date() }).where(eq(accounts.id, accountId));
  return true;
}

/**
 * The monthly re-valuation (runs daily, acts only on what is due): properties set to auto-value
 * whose last estimate is a month old, skipping ones that failed in the last week. Stops for a
 * household as soon as its cap is used up. A deactivated member's private home is left alone (nobody can see it).
 */
export async function runPropertyValueJob(db: DbOrTx, fetchImpl: typeof fetch = fetch): Promise<string> {
  const rows = await db.execute<{ id: string; household_id: string; timezone: string; metadata: Record<string, unknown> }>(sql`
    select a.id, a.household_id, h.timezone, a.metadata
    from accounts a
    join households h on h.id = a.household_id
    join valuation_settings v on v.household_id = a.household_id and v.encrypted_api_key is not null
    where a.provider = 'manual' and a.account_class = 'real_estate' and not a.is_archived and a.merged_into_id is null
      and (a.visibility = 'shared' or exists (
        select 1 from account_members m join users u on u.id = m.user_id where m.account_id = a.id and m.access_level = 'owner' and u.is_active))
      and a.metadata->'property'->>'autoValue' = 'true' and a.currency = 'USD'
    order by a.created_at
  `);
  let valued = 0;
  let failed = 0;
  const capped = new Set<string>();
  for (const r of rows) {
    if (capped.has(r.household_id)) continue;
    const info = propertyOf(r.metadata);
    const today = todayISO(r.timezone);
    if (!info?.address.trim()) continue;
    if (info.last && info.last.date > addDays(today, -REVALUE_AFTER_DAYS)) continue;
    if (info.errorDate && info.errorDate > addDays(today, -RETRY_AFTER_DAYS)) continue;
    try {
      await estimatePropertyValue(db, r.id, fetchImpl);
      valued++;
    } catch (err) {
      failed++;
      if (err instanceof ValuationError && err.capped) capped.add(r.household_id);
    }
  }
  return `${valued} propert${valued === 1 ? "y" : "ies"} valued, ${failed} failed${capped.size ? `, ${capped.size} household(s) at their monthly cap` : ""}`;
}
