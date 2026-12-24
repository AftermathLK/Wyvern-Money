import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getAccountAccess, type AuthContext } from "@/lib/auth/access";
import { dayLabel } from "@/lib/dates";
import { db } from "@/lib/db";
import { transactionAliases, type transactions } from "@/lib/db/schema";
import { isEmailAlertRow } from "@/lib/email/plan";
import { ACTOR_KINDS, CHANGE_FIELDS, groupChanges, type ActorKind, type ChangeEntry, type ChangeField, type ChangeGroup } from "@/lib/finance/change-history";
import { differentNames } from "@/lib/finance/feed-match";
import { isManualEntry } from "@/lib/finance/manual-entries";
import { formatCents } from "@/lib/money";
import { getCategoryIndex } from "./reports";

/**
 * A transaction's change history for someone who can see it (the caller checked viewer access). Names follow what
 * the viewer may know: another member's personal category is "<Name>'s personal", an account they can't see is
 * "an account you can't see". Whoever can see the transaction sees its history.
 */

/** At most this many changes are shown, newest first. */
const HISTORY_LIMIT = 200;

export interface TransactionHistory {
  added: { at: string; how: string };
  lockedThrough: string | null;
  /** What other feeds of a merged account call it, when that is clearly another name (`feed`: only for that feed's owner). */
  otherNames: { feed: string | null; description: string; date: string }[];
  groups: ChangeGroup[];
  /** More changes exist than are shown. */
  more: boolean;
}

type TxRow = typeof transactions.$inferSelect;

const actorOf = (v: string): ActorKind => ((ACTOR_KINDS as readonly string[]).includes(v) ? (v as ActorKind) : "system");
const fieldOf = (v: string): ChangeField | null => ((CHANGE_FIELDS as readonly string[]).includes(v) ? (v as ChangeField) : null);

/** Where the row came from, worked out from its id (as Data coverage does). */
async function addedHow(tx: TxRow): Promise<string> {
  const ext = tx.externalId.replace(/^merge:[0-9a-f-]{36}:/, "");
  if (isManualEntry(ext)) {
    const by = (tx.rawPayload as { enteredBy?: unknown } | null)?.enteredBy;
    const name = typeof by === "string" ? await userName(tx.householdId, by) : null;
    return name ? `Entered by hand by ${name}` : "Entered by hand";
  }
  if (isEmailAlertRow(ext)) return "From an alert email";
  if (tx.importBatchId) {
    const [b] = await db.execute<{ pdf: boolean }>(sql`
      select (kind = 'plan' or lower(coalesce(file_name, '')) like '%.pdf') as pdf from import_batches where id = ${tx.importBatchId}::uuid
    `);
    return b?.pdf ? "From a PDF statement" : "Imported from a file";
  }
  if (ext.startsWith("csv:")) return "Imported from a file";
  return "From the bank feed";
}

async function otherNames(auth: AuthContext, tx: TxRow): Promise<TransactionHistory["otherNames"]> {
  const rows = await db
    .select({ accountId: transactionAliases.accountId, reported: transactionAliases.reported })
    .from(transactionAliases)
    .where(and(eq(transactionAliases.transactionId, tx.id), isNotNull(transactionAliases.reported)));
  const out: TransactionHistory["otherNames"] = [];
  for (const r of rows) {
    if (!r.reported || !differentNames(r.reported.merchantKey, tx.merchantKey)) continue;
    const a = await getAccountAccess(auth, r.accountId);
    out.push({ feed: a?.accessLevel === "owner" ? a.account.customName || a.account.name : null, description: r.reported.description, date: r.reported.date });
  }
  return out;
}

async function userName(householdId: string, id: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [u] = await db.execute<{ n: string }>(sql`select display_name as n from users where id = ${id}::uuid and household_id = ${householdId}::uuid`);
  return u?.n ?? null;
}

export async function getTransactionHistory(auth: AuthContext, tx: TxRow): Promise<TransactionHistory> {
  const [rows, index, lock] = await Promise.all([
    db.execute<{ at: string; actor: string; user_name: string | null; field: string; old_value: unknown; new_value: unknown; held: boolean }>(sql`
      select c.changed_at::text as at, c.actor, u.display_name as user_name, c.field, c.old_value, c.new_value, c.held
      from transaction_changes c left join users u on u.id = c.user_id and u.household_id = c.household_id
      where c.transaction_id = ${tx.id}::uuid
      order by c.changed_at desc, c.id desc
      limit ${HISTORY_LIMIT + 1}
    `),
    getCategoryIndex(auth),
    tx.reconciliationId
      ? db.execute<{ d: string }>(sql`select closing_date::text as d from reconciliations where id = ${tx.reconciliationId}::uuid`)
      : Promise.resolve([] as { d: string }[]),
  ]);
  const entries: ChangeEntry[] = rows.slice(0, HISTORY_LIMIT).flatMap((r) => {
    const field = fieldOf(r.field);
    return field
      ? [{ at: new Date(r.at).toISOString(), actor: actorOf(r.actor), userName: r.user_name, field, oldValue: r.old_value, newValue: r.new_value, held: r.held }]
      : [];
  });

  // Account names only for accounts the viewer can open now.
  const accountIds = new Set<string>();
  for (const e of entries) {
    if (e.field !== "account") continue;
    for (const v of [e.oldValue, e.newValue]) if (typeof v === "string") accountIds.add(v);
  }
  const accountNames = new Map<string, string>();
  for (const id of accountIds) {
    const a = await getAccountAccess(auth, id);
    if (a) accountNames.set(id, a.account.customName || a.account.name);
  }

  const groups = groupChanges(entries, {
    category: (id) => index.get(id)?.label ?? "a deleted category",
    account: (id) => accountNames.get(id) ?? "an account you can't see",
    money: (cents) => formatCents(cents, { currency: tx.currency }),
    day: (iso) => dayLabel(iso, true),
  });
  return {
    added: { at: tx.createdAt.toISOString(), how: await addedHow(tx) },
    lockedThrough: lock[0]?.d ?? null,
    otherNames: await otherNames(auth, tx),
    groups,
    more: rows.length > HISTORY_LIMIT,
  };
}
