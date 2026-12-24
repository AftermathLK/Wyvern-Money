import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accountBalanceSnapshots, accounts, holdings, holdingSnapshots } from "@/lib/db/schema";

/**
 * A balance the bank stated for the day itself: a PDF statement's, a balance file's, a statement email's. A sync reports the
 * balance of the moment, so on that day it changes the account's current balance and leaves this one: Data coverage checks the
 * transactions against it, and Undo of its import expects it.
 */
const STATED_SOURCES = ["statement", "import", "email"];
const notStated = sql`account_balance_snapshots.source not in (${sql.join(
  STATED_SOURCES.map((s) => sql`${s}`),
  sql`, `,
)})`;

/** Upsert one account's balance snapshot for a day (unique per account/day). */
export async function upsertAccountSnapshot(
  db: DbOrTx,
  accountId: string,
  snapshotDate: string,
  balanceCents: number,
  source: "sync" | "manual" | "seed" | "import" | "cron" | "estimate" = "sync",
) {
  await db
    .insert(accountBalanceSnapshots)
    .values({ accountId, snapshotDate, balanceCents, source })
    .onConflictDoUpdate({
      target: [accountBalanceSnapshots.accountId, accountBalanceSnapshots.snapshotDate],
      set: { balanceCents, source, updatedAt: new Date() },
      ...(source === "sync" ? { setWhere: notStated } : {}),
    });
}

/** Snapshot every account of a connection (and its holdings) for `snapshotDate`; one whose provider never gave a balance has none to record. */
export async function snapshotConnection(db: DbOrTx, connectionId: string, snapshotDate: string) {
  await db.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source)
    select id, ${snapshotDate}::date, current_balance_cents, 'sync' from accounts where connection_id = ${connectionId} and balance_updated_at is not null
    on conflict (account_id, snapshot_date) do update set balance_cents = excluded.balance_cents, source = excluded.source, updated_at = now()
      where ${notStated}
  `);
  await db.execute(sql`
    insert into holding_snapshots (account_id, security_key, snapshot_date, ticker, quantity, price, market_value_cents)
    select h.account_id, h.security_key, ${snapshotDate}::date, h.ticker, h.quantity, h.price, h.market_value_cents
    from holdings h join accounts a on a.id = h.account_id
    where a.connection_id = ${connectionId}
    on conflict (account_id, security_key, snapshot_date) do update set
      quantity = excluded.quantity, price = excluded.price, market_value_cents = excluded.market_value_cents, ticker = excluded.ticker
  `);
}

/** Snapshot a single account + its holdings (manual balance updates / manual holdings). */
export async function snapshotAccount(db: DbOrTx, accountId: string, snapshotDate: string, source: "manual" | "sync" = "manual") {
  const acct = await db.query.accounts.findFirst({ where: eq(accounts.id, accountId) });
  if (!acct) return;
  await upsertAccountSnapshot(db, accountId, snapshotDate, acct.currentBalanceCents, source);
  const rows = await db.select().from(holdings).where(eq(holdings.accountId, accountId));
  for (const h of rows) {
    await db
      .insert(holdingSnapshots)
      .values({
        accountId,
        securityKey: h.securityKey,
        snapshotDate,
        ticker: h.ticker,
        quantity: h.quantity,
        price: h.price,
        marketValueCents: h.marketValueCents,
      })
      .onConflictDoUpdate({
        target: [holdingSnapshots.accountId, holdingSnapshots.securityKey, holdingSnapshots.snapshotDate],
        set: { quantity: h.quantity, price: h.price, marketValueCents: h.marketValueCents },
      });
  }
}

/**
 * Cron: make sure every non-archived account in a household has a snapshot for `snapshotDate`
 * (accounts that did not sync that day carry their last balance forward; one whose provider never gave a balance has none).
 */
export async function captureMissingSnapshots(db: DbOrTx, householdId: string, snapshotDate: string): Promise<number> {
  const res = await db.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source)
    select a.id, ${snapshotDate}::date, a.current_balance_cents, 'cron'
    from accounts a
    where a.household_id = ${householdId} and a.is_archived = false
      and (a.balance_updated_at is not null or a.provider = 'manual')
    on conflict (account_id, snapshot_date) do nothing
  `);
  await db.execute(sql`
    insert into holding_snapshots (account_id, security_key, snapshot_date, ticker, quantity, price, market_value_cents)
    select h.account_id, h.security_key, ${snapshotDate}::date, h.ticker, h.quantity, h.price, h.market_value_cents
    from holdings h join accounts a on a.id = h.account_id
    where a.household_id = ${householdId} and a.is_archived = false
    on conflict (account_id, security_key, snapshot_date) do nothing
  `);
  return (res as unknown as { count?: number }).count ?? 0;
}

