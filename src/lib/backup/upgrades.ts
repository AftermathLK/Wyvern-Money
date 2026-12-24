/**
 * What the app's updates did to stored rows (the data changes in `drizzle/*.sql`), done to the rows of a backup made before
 * them (cron-safe). A new server ran those migrations while it was empty, so a restored older backup would otherwise keep what
 * they put right. Each one is its migration's change, held to one household: everyone else's rows had it already.
 * A migration that changes existing rows adds its own here (`upgrades.test.ts` finds one that is missing).
 */
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/lib/db";

export interface RowUpgrade {
  /** The migration's file name in `drizzle/`; its number is how many came before it. */
  tag: string;
  changes: (household: SQL) => SQL[];
}

export const ROW_UPGRADES: RowUpgrade[] = [
  {
    // Family merchant memory learned only on personal accounts goes to those accounts' owners.
    tag: "0003_private_merchant_memory",
    changes: (hh) => {
      const privateOnly = sql`
        select m.id from merchant_memory m
        join transactions t on t.household_id = m.household_id and t.merchant_key = m.merchant_key
        join accounts a on a.id = t.account_id
        where m.owner_user_id is null and m.household_id = ${hh}
        group by m.id having bool_and(a.visibility = 'personal')`;
      return [
        sql`
          insert into merchant_memory (household_id, owner_user_id, merchant_key, clean_payee, category_id, confidence, is_confirmed, source, last_applied_at)
          select distinct m.household_id, a.created_by_user_id, m.merchant_key, m.clean_payee, m.category_id, m.confidence, m.is_confirmed, m.source, m.last_applied_at
          from merchant_memory m
          join transactions t on t.household_id = m.household_id and t.merchant_key = m.merchant_key
          join accounts a on a.id = t.account_id
          where m.id in (${privateOnly})
          on conflict on constraint merchant_memory_scope_key_unique do nothing`,
        sql`delete from merchant_memory where id in (${privateOnly})`,
      ];
    },
  },
  {
    // A merged feed is never open to more people than the account it is hidden behind.
    tag: "0035_member_privacy",
    changes: (hh) => [
      sql`
        update accounts feed set visibility = 'personal' from accounts kept
        where feed.household_id = ${hh} and feed.merged_into_id = kept.id and kept.visibility = 'personal' and feed.visibility = 'shared'`,
    ],
  },
  {
    // An account kept by hand is in its household's currency, and so are its transactions and holdings.
    tag: "0037_household_currency",
    changes: (hh) => {
      const byHand = sql`a.household_id = ${hh} and h.id = a.household_id and a.provider = 'manual' and h.base_currency <> 'USD'`;
      return [
        sql`update transactions t set currency = h.base_currency from accounts a, households h where a.id = t.account_id and ${byHand} and t.currency = 'USD'`,
        sql`update holdings p set currency = h.base_currency from accounts a, households h where a.id = p.account_id and ${byHand} and p.currency = 'USD'`,
        sql`update accounts a set currency = h.base_currency from households h where ${byHand} and a.currency = 'USD'`,
      ];
    },
  },
  {
    // The Paperless servers linked before the household kept a list stay allowed; a two-factor setup never finished starts again.
    tag: "0038_sign_in_and_addresses",
    changes: (hh) => [
      sql`
        update households h set paperless_addresses = l.servers
        from (select array_agg(distinct substring(base_url from '^https?://[^/]+')) as servers from paperless_links where household_id = ${hh}) l
        where h.id = ${hh} and l.servers is not null`,
      sql`
        update users set totp_secret_encrypted = null, totp_last_step = null
        where household_id = ${hh} and not totp_enabled and totp_secret_encrypted is not null`,
    ],
  },
];

/** Brings a restored household up to date; `migrations` = how many its server had run when the backup was made (null: not known). */
export async function upgradeRestoredRows(tx: Tx, householdId: string, migrations: number | null) {
  if (migrations === null) return;
  for (const u of ROW_UPGRADES) {
    if (migrations > Number(u.tag.slice(0, 4))) continue;
    for (const change of u.changes(sql`${householdId}::uuid`)) await tx.execute(change);
  }
}
