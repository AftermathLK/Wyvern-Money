import { sql } from "drizzle-orm";
import type { ISODate } from "@/lib/dates";
import type { DbOrTx, Tx } from "@/lib/db";
import { toCents, type Cents } from "@/lib/money";
import { DERIVED_SOURCE } from "./balance-history";
import { COPY_SOURCES, planBalanceShift } from "./manual-entries";

/**
 * Where an entry moves a manual account's balance, applied to the database (cron-safe). Shared by
 * hand entries (`actions/manual-transactions.ts`) and email alerts (`email/ingest.ts`); the rule
 * itself is `planBalanceShift`.
 */

/** Serialize balance changes of these accounts (sorted, so two saves never wait on each other). */
export async function lockAccounts(trx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) {
    await trx.execute(sql`select 1 from accounts where id = ${id}::uuid for update`);
  }
}

/**
 * Move a manual account's balance by `delta` for a new entry dated `date` (`planBalanceShift`): the
 * copies from that day up to the next recorded balance, and the current balance when nothing was
 * recorded after it. (One that changes or goes: `changeEntryBalance`.) The caller holds the account's lock; derived days are rebuilt afterwards.
 */
export async function shiftBalance(trx: Tx, accountId: string, date: ISODate, delta: Cents) {
  const rows = await trx.execute<{ d: string; s: string }>(sql`
    select snapshot_date::text as d, source as s
    from account_balance_snapshots
    where account_id = ${accountId}::uuid and snapshot_date >= ${date}::date and source <> 'derived'
  `);
  const plan = planBalanceShift(
    rows.map((r) => ({ date: r.d, source: r.s })),
    date,
  );
  if (delta && plan.dates.length) {
    // `updated_at` stays: it says when the balance was recorded, which tells a later count apart.
    await trx.execute(sql`
      update account_balance_snapshots set balance_cents = balance_cents + ${delta}
      where account_id = ${accountId}::uuid
        and snapshot_date in (${sql.join(
          plan.dates.map((d) => sql`${d}::date`),
          sql`, `,
        )})
    `);
  }
  if (delta && plan.current) {
    await trx.execute(sql`
      update accounts set current_balance_cents = current_balance_cents + ${delta}, balance_updated_at = now(), updated_at = now()
      where id = ${accountId}::uuid
    `);
  }
  return plan;
}

export interface RecordedBalance {
  /** False when the day already had a balance recorded some other way, which stays. */
  recorded: boolean;
  /** Whether the account's current balance was set from it (nothing was recorded after it). */
  current: boolean;
}

/**
 * Record a balance a bank stated for a manual cash or card account on `date` (an emailed
 * statement notice, on the day its statement closed), as `source`. It replaces a copy or derived balance that day, never one
 * recorded otherwise (a count, an import, a statement, an estimate, an earlier notice). The copies
 * after it, up to the next recorded balance, become this balance plus the posted transactions in
 * between; when nothing was recorded after it, so does the current balance. The caller holds the
 * account's lock; derived days are rebuilt afterwards.
 */
export async function recordBalance(trx: Tx, accountId: string, date: ISODate, balanceCents: Cents, source: string): Promise<RecordedBalance> {
  const copies = sql.join(
    [...COPY_SOURCES, DERIVED_SOURCE].map((s) => sql`${s}`),
    sql`, `,
  );
  const [onDay] = await trx.execute<{ s: string }>(sql`
    select source as s from account_balance_snapshots where account_id = ${accountId}::uuid and snapshot_date = ${date}::date
  `);
  if (onDay && !COPY_SOURCES.has(onDay.s) && onDay.s !== DERIVED_SOURCE) return { recorded: false, current: false };
  const [next] = await trx.execute<{ d: string | null }>(sql`
    select min(snapshot_date)::text as d from account_balance_snapshots
    where account_id = ${accountId}::uuid and snapshot_date > ${date}::date and source not in (${copies})
  `);
  const until = next?.d ?? null;
  await trx.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source)
    values (${accountId}::uuid, ${date}::date, ${balanceCents}, ${source})
    on conflict (account_id, snapshot_date) do update
      set balance_cents = excluded.balance_cents, source = excluded.source, updated_at = now()
  `);
  // Copies carried an older balance forward: they now follow this one.
  await trx.execute(sql`
    update account_balance_snapshots s set balance_cents = ${balanceCents} + coalesce((
      select sum(t.amount_cents) from transactions t
      where t.account_id = s.account_id and t.status <> 'pending' and t.date > ${date}::date and t.date <= s.snapshot_date
    ), 0)
    where s.account_id = ${accountId}::uuid and s.snapshot_date > ${date}::date
      and s.source in (${sql.join(
        [...COPY_SOURCES].map((c) => sql`${c}`),
        sql`, `,
      )})
      ${until ? sql`and s.snapshot_date < ${until}::date` : sql``}
  `);
  if (until) return { recorded: true, current: false };
  await trx.execute(sql`
    update accounts set current_balance_cents = ${balanceCents} + coalesce((
      select sum(t.amount_cents) from transactions t
      where t.account_id = ${accountId}::uuid and t.status <> 'pending' and t.date > ${date}::date
    ), 0), balance_updated_at = now(), updated_at = now()
    where id = ${accountId}::uuid
  `);
  return { recorded: true, current: true };
}

export async function currentBalance(db: DbOrTx, accountId: string): Promise<Cents> {
  const rows = await db.execute<{ c: string }>(sql`select current_balance_cents::text as c from accounts where id = ${accountId}::uuid`);
  return toCents(rows[0]?.c ?? 0);
}
