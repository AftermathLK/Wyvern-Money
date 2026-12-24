import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { ISODate } from "@/lib/dates";
import type { DbOrTx, Tx } from "@/lib/db";
import { accountBalanceSnapshots, holdingSnapshots } from "@/lib/db/schema";
import { STATEMENT_SOURCE } from "./balance-history";
import { PRICED_SOURCE, type PlanHistory } from "./plan-history";
import { daysToOthers, forgetReplaced } from "./statement-balance";

/**
 * Storing a retirement plan's history from its statements (server, cron-safe: no `server-only`). The planner
 * (`plan-history.ts`) decides every figure; this writes its days before the account's own history and removes them
 * again on Undo. The statement rows go in as transactions through the import action, like a CSV's.
 */

const CHUNK = 500;

/** Kind of an `import_batches` row made from plan statements. */
export const PLAN_BATCH_KIND = "plan";

export interface PlanAccountState {
  /** The account's first balance or holdings of its own: plan days stop the day before. */
  ownFrom: ISODate | null;
  /** Its first transaction: statement rows from that day on are left to it. */
  activityFrom: ISODate | null;
  holdings: { key: string; ticker: string | null; name: string | null }[];
  /** A plan import into it that isn't undone. */
  activeImport: boolean;
}

export async function planAccountState(tx: DbOrTx, accountId: string): Promise<PlanAccountState> {
  const [row] = (await tx.execute(sql`
    select
      least(
        (select min(snapshot_date) from account_balance_snapshots where account_id = ${accountId}::uuid and source <> 'derived'),
        (select min(snapshot_date) from holding_snapshots where account_id = ${accountId}::uuid)
      )::text as own_from,
      (select min(date) from transactions where account_id = ${accountId}::uuid)::text as activity_from,
      exists (
        select 1 from import_batches where account_id = ${accountId}::uuid and kind = ${PLAN_BATCH_KIND} and undone_at is null
      ) as active
  `)) as unknown as { own_from: string | null; activity_from: string | null; active: boolean }[];
  const holdings = (await tx.execute(sql`
    select security_key as key, ticker, name from holdings where account_id = ${accountId}::uuid
  `)) as unknown as { key: string; ticker: string | null; name: string | null }[];
  return { ownFrom: row?.own_from ?? null, activityFrom: row?.activity_from ?? null, holdings: [...holdings], activeImport: !!row?.active };
}

/** What a plan batch keeps in `details.plan`, so Undo removes exactly its days. */
export interface PlanBatchDetails {
  from: ISODate;
  to: ISODate;
  /** Days that carry a statement's own balance (the rest are `priced`). */
  statementDays: ISODate[];
  /** Holding keys written. */
  keys: string[];
  statements: number;
  funds: { name: string; ticker: string | null; reference: string | null }[];
  exchanges: { date: ISODate; how: string }[];
  carried: { from: ISODate; to: ISODate } | null;
  /**
   * Set with an empty `from` and `to` when the account's connection was removed and only the balances reached the account that took
   * its place (`finance/merge.ts`): their days, for Undo.
   */
  balances?: { from: ISODate; to: ISODate };
}

/** The plan's days into the account: balances (never over one that is there) and each day's holdings. */
export async function writePlanDays(
  trx: Tx,
  accountId: string,
  plan: PlanHistory,
  keyOf: (fund: string) => string,
  tickerOf: (fund: string) => string | null,
): Promise<{ balances: number; holdings: number; details: Omit<PlanBatchDetails, "statements" | "funds" | "exchanges"> }> {
  if (!plan.from || !plan.to) return { balances: 0, holdings: 0, details: { from: "", to: "", statementDays: [], keys: [], carried: null } };
  let balances = 0;
  const statementDays: ISODate[] = [];
  for (let i = 0; i < plan.days.length; i += CHUNK) {
    const wrote = await trx
      .insert(accountBalanceSnapshots)
      .values(
        plan.days.slice(i, i + CHUNK).map((d) => ({
          accountId,
          snapshotDate: d.date,
          balanceCents: d.balanceCents,
          source: d.source === "statement" ? STATEMENT_SOURCE : PRICED_SOURCE,
        })),
      )
      .onConflictDoNothing()
      .returning({ date: accountBalanceSnapshots.snapshotDate, source: accountBalanceSnapshots.source });
    balances += wrote.length;
    statementDays.push(...wrote.filter((w) => w.source === STATEMENT_SOURCE).map((w) => w.date));
  }
  const rows = plan.days.flatMap((d) =>
    d.holdings.map((h) => ({
      accountId,
      securityKey: keyOf(h.fund),
      snapshotDate: d.date,
      ticker: tickerOf(h.fund),
      quantity: h.units,
      price: h.price,
      marketValueCents: h.valueCents,
    })),
  );
  let holdings = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const wrote = await trx.insert(holdingSnapshots).values(rows.slice(i, i + CHUNK)).onConflictDoNothing().returning({ key: holdingSnapshots.securityKey });
    holdings += wrote.length;
  }
  return {
    balances,
    holdings,
    details: { from: plan.from, to: plan.to, statementDays: statementDays.sort(), keys: [...new Set(rows.map((r) => r.securityKey))].sort(), carried: plan.carried },
  };
}

/** Undo: the batch's balances and holdings go (its transactions go with the batch, as an import's do). */
export async function removePlanDays(trx: Tx, accountId: string, batchId: string, details: Partial<PlanBatchDetails> | undefined): Promise<number> {
  const span = details?.from && details.to ? { from: details.from, to: details.to } : details?.balances;
  if (!details || !span) return 0;
  const priced = await trx
    .delete(accountBalanceSnapshots)
    .where(
      and(
        eq(accountBalanceSnapshots.accountId, accountId),
        gte(accountBalanceSnapshots.snapshotDate, span.from),
        lte(accountBalanceSnapshots.snapshotDate, span.to),
        eq(accountBalanceSnapshots.source, PRICED_SOURCE),
      ),
    )
    .returning({ d: accountBalanceSnapshots.snapshotDate });
  let removed = priced.length;
  const days = details.statementDays ?? [];
  for (let i = 0; i < days.length; i += CHUNK) {
    const gone = await trx
      .delete(accountBalanceSnapshots)
      .where(
        and(
          eq(accountBalanceSnapshots.accountId, accountId),
          inArray(accountBalanceSnapshots.snapshotDate, days.slice(i, i + CHUNK)),
          eq(accountBalanceSnapshots.source, STATEMENT_SOURCE),
        ),
      )
      .returning({ d: accountBalanceSnapshots.snapshotDate });
    removed += gone.length;
  }
  // A balance file laid over some of its days no longer has them to give back, and has days of its own where it agreed with it.
  await forgetReplaced(trx, accountId, (date, source) => source === PRICED_SOURCE ? date >= span.from && date <= span.to : source === STATEMENT_SOURCE && days.includes(date));
  await daysToOthers(trx, accountId, batchId, [...priced.map((p) => p.d), ...days]);
  if (details.keys?.length) {
    await trx
      .delete(holdingSnapshots)
      .where(
        and(
          eq(holdingSnapshots.accountId, accountId),
          gte(holdingSnapshots.snapshotDate, span.from),
          lte(holdingSnapshots.snapshotDate, span.to),
          inArray(holdingSnapshots.securityKey, details.keys),
        ),
      );
  }
  return removed;
}
