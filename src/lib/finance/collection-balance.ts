/**
 * A collection account's balance and history follow its items (cron-safe: no `server-only`).
 *
 * After any change to its items the account's stored balances are replaced by `balanceRows` (source `collection`):
 * a row where its history starts, one on each day the sum of its items changes, and today; the current balance is
 * today's. History starts the day before the first purchase, but not before the household's own earliest balance,
 * so an old purchase doesn't stretch everyone's net-worth chart back decades.
 */
import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accountBalanceSnapshots, accounts, collectionItems } from "@/lib/db/schema";
import type { ISODate } from "@/lib/dates";
import { balanceRows, historyStartFor, type ItemFacts } from "./collections";

export const COLLECTION_SOURCE = "collection";

type ItemRow = typeof collectionItems.$inferSelect;

export const itemFacts = (r: ItemRow): ItemFacts => ({
  quantity: r.quantity,
  boughtOn: r.boughtOn,
  costCents: r.costCents,
  otherCostsCents: r.otherCostsCents,
  values: r.values ?? [],
  soldOn: r.soldOn,
  salePriceCents: r.salePriceCents,
  sellingCostsCents: r.sellingCostsCents,
});

/** The household's earliest balance on an account that isn't a collection (null when there's none). */
export async function householdHistoryStart(db: DbOrTx, householdId: string): Promise<ISODate | null> {
  const [r] = await db.execute<{ first: string | null }>(sql`
    select min(s.snapshot_date)::text as first
    from account_balance_snapshots s join accounts a on a.id = s.account_id
    where a.household_id = ${householdId} and coalesce(a.metadata->>'collection', '') <> 'true'
  `);
  return r?.first ?? null;
}

/** Replace a collection account's stored balances and current balance with what its items add up to. */
export async function rebuildCollectionBalance(db: DbOrTx, accountId: string, today: ISODate): Promise<void> {
  const [account] = await db.select({ householdId: accounts.householdId }).from(accounts).where(eq(accounts.id, accountId));
  if (!account) return;
  const items = (await db.select().from(collectionItems).where(eq(collectionItems.accountId, accountId)).orderBy(asc(collectionItems.boughtOn))).map(itemFacts);
  const start = historyStartFor(items, await householdHistoryStart(db, account.householdId), today);
  const rows = balanceRows(items, start, today);
  await db.delete(accountBalanceSnapshots).where(eq(accountBalanceSnapshots.accountId, accountId));
  await db.insert(accountBalanceSnapshots).values(rows.map((r) => ({ accountId, snapshotDate: r.date, balanceCents: r.cents, source: COLLECTION_SOURCE })));
  await db
    .update(accounts)
    .set({ currentBalanceCents: rows[rows.length - 1].cents, balanceUpdatedAt: new Date(), updatedAt: new Date() })
    .where(eq(accounts.id, accountId));
}
