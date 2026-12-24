import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { quietly } from "@/lib/db/actor";
import { normalizeMerchant, withoutAccentedLetters } from "./merchant";

/**
 * Names stored by versions that dropped every letter outside A-Z ("BÄCKEREI" became "Bckerei", key "bckerei"), read again
 * (cron-safe). Run after the migrations at every start and after a restore: only rows that still hold what the old reading gave
 * change, so a name a person typed stays and a second run finds nothing.
 */
/** The app's transaction, or the migration script's own. */
interface Runner {
  execute(query: SQL): PromiseLike<unknown>;
}
interface Row {
  [column: string]: unknown;
  id: string;
  household_id: string;
  raw_description: string;
  payee: string;
  merchant_key: string;
  given: string | null;
}
const CHUNK = 1000;
/** Any letter or sign outside ASCII. */
const ACCENTED = "[^\\x01-\\x7F]";

/** What a stored name and key become; null when they aren't the old reading of this row. */
export function readAgain(r: Pick<Row, "raw_description" | "payee" | "merchant_key" | "given">): { key: string; payee: string; was: string; now: string } | null {
  // The bank's own name for the merchant isn't always kept: the payee is it, unless somebody changed that.
  for (const name of [null, r.given, r.payee]) {
    if (name === "") continue;
    const was = withoutAccentedLetters(r.raw_description, name);
    if (was.key !== r.merchant_key) continue;
    const now = normalizeMerchant(r.raw_description, name);
    if (now.key === was.key && now.display === was.display) continue;
    return { key: now.key, payee: r.payee === was.display ? now.display : r.payee, was: was.display, now: now.display };
  }
  return null;
}

/** `household`: only this one. Gives how many transactions changed. The caller makes it one database transaction. */
export async function renameAccentedMerchants(db: Runner, household?: string): Promise<number> {
  const mine = household ? sql`and household_id = ${household}::uuid` : sql``;
  const rows = (await db.execute(sql`
    select id::text as id, household_id::text as household_id, raw_description, payee, merchant_key,
      coalesce(raw_payload->>'merchant_name', raw_payload->>'payee') as given
    from transactions where merchant_key is not null and (raw_description ~ ${ACCENTED} or payee ~ ${ACCENTED}) ${mine}`)) as Row[];
  const renamed = new Map<string, Map<string, number>>();
  const respelled = new Map<string, { household: string; key: string; was: string; now: string }>();
  const changes = [...rows].flatMap((r) => {
    const now = readAgain(r);
    if (!now) return [];
    if (now.key !== r.merchant_key) {
      const at = `${r.household_id}|${r.merchant_key}`;
      const to = renamed.get(at) ?? new Map<string, number>();
      renamed.set(at, to.set(now.key, (to.get(now.key) ?? 0) + 1));
    }
    if (now.was !== now.now) respelled.set(`${r.household_id}|${r.merchant_key}|${now.was}`, { household: r.household_id, key: r.merchant_key, was: now.was, now: now.now });
    return [{ id: r.id, key: now.key, payee: now.payee }];
  });
  // The bank's words were read wrong; nobody changed anything, so no history.
  await quietly(db as DbOrTx, async () => {
    for (let i = 0; i < changes.length; i += CHUNK) {
      await db.execute(sql`
        update transactions t set merchant_key = x.key, payee = x.payee
        from jsonb_to_recordset(${JSON.stringify(changes.slice(i, i + CHUNK))}::text::jsonb) as x(id uuid, key text, payee text) where t.id = x.id`);
    }
  });
  await feedReports(db, mine);
  // A name learned or tracked as it was shown then.
  for (const s of respelled.values()) {
    const own = sql`household_id = ${s.household}::uuid and merchant_key = ${s.key}`;
    await db.execute(sql`update merchant_memory set clean_payee = ${s.now} where ${own} and clean_payee = ${s.was}`);
    await db.execute(sql`update recurring_series set payee = ${s.now} where ${own} and payee = ${s.was}`);
    await db.execute(sql`update recurring_series set name = ${s.now} where ${own} and name = ${s.was}`);
  }
  // What was learned or tracked under the old key goes by the new one; both, where other rows still have the old.
  for (const [at, to] of renamed) {
    const [hh, was] = [at.slice(0, 36), at.slice(37)];
    const now = [...to].sort((a, b) => b[1] - a[1])[0][0];
    const old = sql`household_id = ${hh}::uuid and merchant_key = ${was}`;
    await db.execute(sql`
      insert into merchant_memory (household_id, owner_user_id, merchant_key, clean_payee, category_id, confidence, is_confirmed, source, last_applied_at)
      select household_id, owner_user_id, ${now}, clean_payee, category_id, confidence, is_confirmed, source, last_applied_at
      from merchant_memory where ${old} on conflict on constraint merchant_memory_scope_key_unique do nothing`);
    const [left] = (await db.execute(sql`select 1 from transactions where ${old} limit 1`)) as unknown[];
    if (left) continue;
    await db.execute(sql`delete from merchant_memory where ${old}`);
    await db.execute(sql`update recurring_series set merchant_key = ${now} where ${old}`);
    await db.execute(sql`
      update saved_reports set definition = jsonb_set(definition, '{merchants,values}',
        (select jsonb_agg(case when v = to_jsonb(${was}::text) then to_jsonb(${now}::text) else v end) from jsonb_array_elements(definition->'merchants'->'values') v))
      where household_id = ${hh}::uuid and definition->'merchants'->'values' @> to_jsonb(array[${was}::text])`);
  }
  return changes.length;
}

/** What each feed itself said of a row two feeds share (`transaction_aliases.reported`), given back when they are unmerged. */
async function feedReports(db: Runner, mine: SQL) {
  const rows = (await db.execute(sql`
    select a.account_id::text as account_id, a.external_id, a.reported->>'description' as raw_description, a.reported->>'payee' as payee,
      a.reported->>'merchantKey' as merchant_key, null as given
    from transaction_aliases a where (a.reported->>'description' ~ ${ACCENTED} or a.reported->>'payee' ~ ${ACCENTED}) ${mine}`)) as (Row & { account_id: string; external_id: string })[];
  for (const r of rows) {
    const now = readAgain(r);
    if (!now) continue;
    await db.execute(sql`
      update transaction_aliases set reported = reported || ${JSON.stringify({ payee: now.payee, merchantKey: now.key })}::text::jsonb
      where account_id = ${r.account_id}::uuid and external_id = ${r.external_id}`);
  }
}
