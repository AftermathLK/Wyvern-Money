import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { partsDiffer, partValues, type ChangeField } from "./change-history";

/**
 * The change history entries the database trigger can't write itself (cron-safe): a split's parts (they live in
 * `transaction_splits`), and what a bank feed reported for a row in a locked statement that wasn't applied. The
 * actor is the transaction's `dm.actor` (see `db/actor.ts`), like the trigger's.
 */

const ACTOR_SQL = sql`coalesce(current_setting('dm.actor', true), '')`;

async function insertEntry(tx: DbOrTx, transactionId: string, field: ChangeField, oldValue: unknown, newValue: unknown, held: boolean) {
  await tx.execute(sql`
    insert into transaction_changes (household_id, transaction_id, actor, user_id, field, old_value, new_value, held)
    select t.household_id, t.id,
      case when a.v = '' then 'system' else left(split_part(a.v, ':', 1), 16) end,
      case when split_part(a.v, ':', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then split_part(a.v, ':', 2)::uuid end,
      ${field}, ${JSON.stringify(oldValue ?? null)}::jsonb, ${JSON.stringify(newValue ?? null)}::jsonb, ${held}
    from transactions t, (select ${ACTOR_SQL} as v) a
    where t.id = ${transactionId}::uuid and a.v <> 'quiet'
  `);
}

/** A split's parts changed (made, edited, followed a new amount, or removed). Nothing when they're the same. */
export async function logPartsChange(
  tx: DbOrTx,
  transactionId: string,
  before: { categoryId: string | null; amountCents: number }[],
  after: { categoryId: string | null; amountCents: number }[],
) {
  const a = partValues(before);
  const b = partValues(after);
  if (!partsDiffer(a, b)) return;
  await insertEntry(tx, transactionId, "parts", a, b, false);
}

/**
 * A bank feed reported another amount or date for a locked row, or removed it: kept as it is, and said once (the
 * same report again isn't repeated).
 */
export async function logHeldChange(tx: DbOrTx, transactionId: string, field: "amount" | "date" | "removed", locked: unknown, reported: unknown) {
  const [last] = await tx.execute<{ v: unknown }>(sql`
    select new_value as v from transaction_changes
    where transaction_id = ${transactionId}::uuid and field = ${field} and held
    order by changed_at desc, id desc limit 1
  `);
  if (last && JSON.stringify(last.v ?? null) === JSON.stringify(reported ?? null)) return;
  await insertEntry(tx, transactionId, field, locked, reported, true);
}
