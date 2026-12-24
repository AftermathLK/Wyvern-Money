import { and, eq, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accountMembers } from "@/lib/db/schema";

/**
 * Shared accounts: every active household member gets a member row (default `editor`).
 * Existing rows are kept untouched so re-sharing restores previously chosen levels.
 */
export async function ensureSharedMembership(
  db: DbOrTx,
  accountId: string,
  householdId: string,
  defaultLevel: "editor" | "viewer" = "editor",
) {
  await db.execute(sql`
    insert into account_members (account_id, user_id, access_level)
    select ${accountId}::uuid, u.id, ${defaultLevel}::access_level
    from users u
    where u.household_id = ${householdId}::uuid and u.is_active = true
    on conflict (account_id, user_id) do nothing
  `);
}

/**
 * The feeds merged into an account are never open to more people than it is, now or once they are taken back out: otherwise their
 * old member rows would open them, and what was moved or written since. Into a personal account: personal with it (for good: sharing
 * the account again leaves them, since a feed taken back out is an account of its own). Into a shared one: nobody it isn't shared
 * with (a member who was away when it was shared has no row), and nobody edits a feed whose account they may only look at.
 * Called whenever feeds join an account, leave it, or its sharing changes.
 */
export async function closeMergedFeeds(db: DbOrTx, keptAccountId: string) {
  await db.execute(sql`
    update accounts feed set visibility = 'personal', updated_at = now()
    from accounts kept
    where kept.id = ${keptAccountId}::uuid and kept.visibility = 'personal'
      and feed.merged_into_id = kept.id and feed.visibility = 'shared'
  `);
  await db.execute(sql`
    update account_members own set access_level = 'viewer'
    from accounts feed, account_members kept
    where feed.merged_into_id = ${keptAccountId}::uuid and own.account_id = feed.id
      and kept.account_id = ${keptAccountId}::uuid and kept.user_id = own.user_id
      and own.access_level = 'editor' and kept.access_level = 'viewer'
  `);
  await db.execute(sql`
    delete from account_members own
    using accounts feed, accounts kept
    where kept.id = ${keptAccountId}::uuid and kept.visibility = 'shared'
      and feed.merged_into_id = kept.id and own.account_id = feed.id and own.access_level <> 'owner'
      and not exists (select 1 from account_members k where k.account_id = kept.id and k.user_id = own.user_id)
  `);
}

/** Non-owner member rows of an account (dormant while the account is personal). */
export function nonOwnerMembers(accountId: string) {
  return and(eq(accountMembers.accountId, accountId), ne(accountMembers.accessLevel, "owner"));
}
