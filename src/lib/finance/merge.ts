import { upsertAccountSnapshot } from "@/lib/providers/snapshots";
import { and, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx, Tx } from "@/lib/db";
import { movingLockedRows, setActor } from "@/lib/db/actor";
import {
  accountBalanceSnapshots,
  accountMembers,
  accounts,
  importBatches,
  importProfiles,
  recurringSeries,
  rules,
  transactionAliases,
  transactionReceipts,
  transactions,
  transactionSplits,
} from "@/lib/db/schema";
import type { RuleConditions } from "@/lib/db/schema/types";
import type { PlanBatchDetails } from "./plan-import";
import { differentNames, matchTransactions, MERGE_MATCH_WINDOW_DAYS, namePair, PENDING_POSTS_WITHIN_DAYS, type FeedReport, type MatchCandidate } from "./feed-match";
import { moveRefunds } from "./refund-carry";
import { closeMergedFeeds, nonOwnerMembers } from "./sharing";
import { applySplitParts, loadSplitParts, replaceSplits } from "./splits";
import { dissolvePairsOf, releasePartners } from "./transfers";

/**
 * Account groups: several feeds (connections / providers) of ONE real account.
 *
 * The kept account (the *primary*) is the one everybody sees; each duplicate feed stays linked as a
 * hidden *source* (`accounts.merged_into_id = primary`) and keeps syncing:
 *   - balance: the group shows the freshest balance any feed reported (`balance_updated_at`);
 *   - transactions: every feed writes into the primary. A source's own rows there are
 *     `external_id = merge:<sourceId>:<its id>`; `transaction_aliases (feed account, feed id)` points
 *     at the row a feed's transaction became, so it is found again instead of inserted twice, and a
 *     transaction two feeds both report is matched (`feed-match.ts`: same amount, dates ≤ 3 days apart) and kept once.
 *     What the feed itself said of a row another one created stays beside its id (`reported`), so unmerging gives it back.
 * Only the feed whose row it is may rewrite it. That is the feed that created it, until another one posts what this one still
 * calls pending: then it is the other's (`keepAsLink`), so each feed's posted transaction finds it, whichever comes first.
 * When the feed takes it back, it becomes the other's too (`handOverShared`). Holdings stay with each feed (the primary shows its own). What a person set on the account or points at it (its
 * typed details, goals, plans, reports, rules…) belongs to the group: `promoteSource` and `repointAccountReferences` carry it.
 *
 * Everything here runs inside the caller's DB transaction after `lockAccountGroups`.
 */

type AccountRow = typeof accounts.$inferSelect;
type TxRow = typeof transactions.$inferSelect;
type TxInsert = typeof transactions.$inferInsert;

/** External id of a row a source feed added to the account it is merged into. */
export const mergedExternalId = (sourceAccountId: string, externalId: string) => `merge:${sourceAccountId}:${externalId}`;
export const isMergedExternalId = (externalId: string) => externalId.startsWith("merge:");

/** Sync persistence and merge/unmerge of one household never interleave (cheap, transaction-scoped). */
export async function lockAccountGroups(tx: Tx, householdId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`dm-account-groups:${householdId}`}, 0))`);
}

// -------------------------------------------------------------------------------------------------
// Merge / unmerge / promote (inside a DB transaction, after lockAccountGroups)
// -------------------------------------------------------------------------------------------------

/** The feed whose row it is, and that feed's id for it. */
const feedIdOf = (r: Pick<TxRow, "accountId" | "externalId">) => {
  if (!isMergedExternalId(r.externalId)) return { accountId: r.accountId, externalId: r.externalId };
  const [, accountId] = r.externalId.split(":");
  return { accountId, externalId: r.externalId.slice(mergedExternalId(accountId, "").length) };
};

const rowReport = (r: TxRow): FeedReport => ({
  date: r.date,
  authorizedDate: r.authorizedDate,
  amountCents: r.amountCents,
  currency: r.currency,
  description: r.rawDescription,
  payee: r.payee,
  merchantKey: r.merchantKey ?? "",
  pending: r.status === "pending",
});

/**
 * A row stops being its feed's own, because another one has it posted: the feed keeps a link to it (or to `toId`, the row that takes its
 * place) with what it said, as old as the row, so what it says next about its charge is found. The caller gives the row its new id.
 */
export async function keepAsLink(tx: Tx, row: TxRow, toId: string = row.id) {
  const own = feedIdOf(row);
  const [feed] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, own.accountId));
  if (!feed) return;
  const said = { transactionId: toId, reported: rowReport(row), createdAt: row.createdAt };
  await tx
    .insert(transactionAliases)
    .values({ ...own, householdId: row.householdId, ...said })
    .onConflictDoUpdate({ target: [transactionAliases.accountId, transactionAliases.externalId], set: said });
}

/** Rows of a group's account that are other feeds' and that this feed has no id for: what a transaction it lists may be. */
export async function rowsOfOtherFeeds(tx: DbOrTx, feed: Pick<AccountRow, "id" | "mergedIntoId">, from: string, to: string): Promise<TxRow[]> {
  return tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, feed.mergedIntoId ?? feed.id),
        sql`${transactions.date} between ${from}::date and ${to}::date`,
        // A kept account's own rows have plain ids; a source's are `merge:<it>:…`.
        feed.mergedIntoId ? sql`${transactions.externalId} not like ${`merge:${feed.id}:%`}` : sql`${transactions.externalId} like 'merge:%'`,
        sql`not exists (select 1 from transaction_aliases l where l.transaction_id = ${transactions.id} and l.account_id = ${feed.id}::uuid)`,
      ),
    );
}

/** Rows of a feed that is gone: its connection was removed, and the rest of the group kept what it had reported. */
const ofRemovedFeed = sql`${transactions.externalId} like 'merge:%'
  and not exists (select 1 from accounts f where f.id::text = split_part(${transactions.externalId}, ':', 2))`;

/**
 * Which of these accounts hold any. What a feed lists there may be such a row, as in a group: one bank link is often days ahead of the
 * other, and the one that was removed may have been.
 */
export async function withRemovedFeeds(tx: DbOrTx, accountIds: string[]): Promise<Set<string>> {
  if (!accountIds.length) return new Set();
  const rows = await tx.selectDistinct({ id: transactions.accountId }).from(transactions).where(and(inArray(transactions.accountId, accountIds), ofRemovedFeed));
  return new Set(rows.map((r) => r.id));
}

/**
 * Pending charges only a removed connection had: a feed that is left takes one over when it posts it; once the days in which a charge
 * posts are over, nobody will say any more what became of it, and it goes. How many did.
 */
export async function dropLeftPending(db: Pick<typeof import("@/lib/db").db, "transaction" | "selectDistinct">): Promise<number> {
  const left = and(
    eq(transactions.status, "pending"),
    isNull(transactions.reconciliationId),
    sql`${transactions.date} < current_date - ${PENDING_POSTS_WITHIN_DAYS + 1}::int`,
    ofRemovedFeed,
    sql`not exists (select 1 from transaction_aliases l where l.transaction_id = ${transactions.id})`,
  );
  let gone = 0;
  for (const { id: householdId } of await db.selectDistinct({ id: transactions.householdId }).from(transactions).where(left)) {
    gone += await db.transaction(async (tx) => {
      await lockAccountGroups(tx, householdId);
      await setActor(tx, "merge");
      const rows = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.householdId, householdId), left)).orderBy(transactions.id).for("update");
      if (!rows.length) return 0;
      const ids = rows.map((r) => r.id);
      await releasePartners(tx, ids);
      await tx.delete(transactions).where(inArray(transactions.id, ids));
      return ids.length;
    });
  }
  return gone;
}

/** A row as something to match (`feed-match.ts`). */
export const asCandidate = (r: TxRow): MatchCandidate => ({ id: r.id, amountCents: r.amountCents, date: r.date, authorizedDate: r.authorizedDate, merchantKey: r.merchantKey, pending: r.status === "pending" });

/**
 * Names that belong together for a feed (`namePair`: its own, the group's), of those given: it called a row of that name so before
 * (a match from before names were kept says only that it matched one: then any of its names does, until it has said one), or the
 * two already stood apart in the account like this, the same amount within the window with neither feed knowing the other's row,
 * at two different amounts: once may be two purchases that each bank missed one of.
 */
export async function namesSeenTogether(tx: DbOrTx, feedId: string, targetId: string, incoming: string[], candidates: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!incoming.length || !candidates.length) return out;
  const texts = (list: string[]) => sql.join([...new Set(list)].map((k) => sql`${k}`), sql`, `);
  const matched = await tx.execute<{ theirs: string; own: string | null }>(sql`
    select distinct t.merchant_key as theirs, al.reported->>'merchantKey' as own
    from transaction_aliases al join transactions t on t.id = al.transaction_id
    where al.account_id = ${feedId}::uuid and t.account_id = ${targetId}::uuid and t.merchant_key in (${texts(candidates)})
      and t.external_id <> ${`merge:${feedId}:`} || al.external_id
  `);
  const said = new Set(matched.filter((m) => m.own !== null).map((m) => m.theirs));
  for (const m of matched) {
    if (m.own !== null) out.add(namePair(m.own, m.theirs));
    else if (!said.has(m.theirs)) for (const k of incoming) out.add(namePair(k, m.theirs));
  }
  const own = (t: string) => (feedId === targetId ? sql.raw(`${t}.external_id not like 'merge:%'`) : sql`${sql.raw(t)}.external_id like ${`merge:${feedId}:%`}`);
  const apart = await tx.execute<{ own: string; theirs: string }>(sql`
    select a.merchant_key as own, b.merchant_key as theirs
    from transactions a join transactions b on b.account_id = a.account_id and b.id <> a.id and b.amount_cents = a.amount_cents
      and abs(b.date - a.date) <= ${MERGE_MATCH_WINDOW_DAYS}::int
    where a.account_id = ${targetId}::uuid and ${own("a")} and not (${own("b")})
      and a.merchant_key in (${texts(incoming)}) and b.merchant_key in (${texts(candidates)})
      and not exists (select 1 from transaction_aliases x where x.transaction_id = a.id and x.account_id <> ${feedId}::uuid)
      and not exists (select 1 from transaction_aliases x where x.transaction_id = b.id and x.account_id = ${feedId}::uuid)
    group by a.merchant_key, b.merchant_key having count(distinct a.amount_cents) > 1
  `);
  for (const m of apart) out.add(namePair(m.own, m.theirs));
  return out;
}

/** What other feeds than its own say of these rows: one that has it posted before one that calls it pending, the kept account's own link first, then the oldest. */
async function linksOfOthers(tx: Tx, ids: string[]) {
  const out = new Map<string, { row: TxRow; links: (typeof transactionAliases.$inferSelect)[] }>();
  for (const part of chunk(ids)) {
    const rows = await tx
      .select({ link: transactionAliases, row: transactions })
      .from(transactionAliases)
      .innerJoin(transactions, eq(transactions.id, transactionAliases.transactionId))
      .where(inArray(transactions.id, part))
      .orderBy(transactionAliases.createdAt, transactionAliases.accountId, transactionAliases.externalId);
    for (const { link, row } of rows) {
      if (link.accountId === feedIdOf(row).accountId) continue;
      const links = out.get(row.id)?.links ?? [];
      out.set(row.id, { row, links: [...links, link] });
    }
  }
  const last = (row: TxRow, l: typeof transactionAliases.$inferSelect) => (l.reported?.pending ? 2 : 0) + (l.accountId === row.accountId ? 0 : 1);
  for (const { row, links } of out.values()) links.sort((a, b) => last(row, a) - last(row, b));
  return out;
}

/** Those of these rows that another feed than their own reports as well. */
export const sharedRows = async (tx: Tx, ids: string[]): Promise<Set<string>> => new Set((await linksOfOthers(tx, ids)).keys());

/**
 * The feed (or import, or person) that made these rows takes them back. One that another feed of the group still reports is
 * that feed's from now on, with its own date, amount and words (`asReported`): its bank won't send it again, so deleting it
 * would lose a real transaction. The ids of the rows nobody else has are returned, for the caller to delete. The caller holds the rows'
 * locks and has ended the leaving feed's own links to them.
 */
export async function handOverShared(tx: Tx, ids: string[]): Promise<string[]> {
  const shared = await linksOfOthers(tx, ids);
  for (const { row: r, links } of shared.values()) {
    const [next] = links;
    const said = next.reported;
    const others = !!said && differentNames(said.merchantKey, r.merchantKey);
    if (r.transferPairId && said && (others || said.pending || said.amountCents !== r.amountCents || said.currency !== r.currency || (said.date !== r.date && !r.transferUserSet))) {
      await dissolvePairsOf(tx, [r.id]);
    }
    if (r.isSplit && !keepsSplit(r, said)) await tx.delete(transactionSplits).where(eq(transactionSplits.transactionId, r.id));
    const link = and(eq(transactionAliases.accountId, next.accountId), eq(transactionAliases.externalId, next.externalId));
    if (next.accountId === r.accountId) await tx.delete(transactionAliases).where(link);
    else await tx.update(transactionAliases).set({ reported: null, importBatchId: null }).where(link);
    await tx
      .update(transactions)
      .set({
        ...(said ? asReported(r, said) : {}),
        externalId: next.accountId === r.accountId ? next.externalId : mergedExternalId(next.accountId, next.externalId),
        importBatchId: next.importBatchId,
        updatedAt: new Date(),
      })
      .where(eq(transactions.id, r.id));
  }
  return ids.filter((id) => !shared.has(id));
}

function chunk<T>(arr: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Whatever names `fromId` now names `toId`: recurring series, import profiles, locked statements, rule conditions, saved
 * reports' account filters, retirement plans, the debts planned bonuses go to, and goals. A new place that stores an
 * account's id joins them. `replaced`: `toId` takes over as the same account. `merged`: a second account joins it, so a
 * goal's link stays (it is read as the kept account, and unmerging gives it back), and so does "all but `fromId`",
 * which never left the kept one out.
 */
async function repointAccountReferences(tx: Tx, householdId: string, fromId: string, toId: string, how: "replaced" | "merged") {
  await tx.execute(sql`update reconciliations set account_id = ${toId}::uuid where account_id = ${fromId}::uuid`);
  if (how === "replaced") {
    await tx.execute(sql`
      insert into goal_accounts (goal_id, account_id) select goal_id, ${toId}::uuid from goal_accounts where account_id = ${fromId}::uuid
      on conflict do nothing
    `);
    await tx.execute(sql`delete from goal_accounts where account_id = ${fromId}::uuid`);
  }
  // Lists of accounts kept in JSON: replaced in place, and named once when both were in the list.
  const swapped = (list: SQL) => sql`(
    select coalesce(jsonb_agg(v order by at), '[]'::jsonb) from (
      select v, min(at) as at from (
        select case when e.v = ${fromId} then ${toId} else e.v end as v, e.at from jsonb_array_elements_text(${list}) with ordinality as e(v, at)
      ) x group by v
    ) y)`;
  await tx.execute(sql`
    update saved_reports set definition = jsonb_set(definition, '{accounts,values}', ${swapped(sql`definition->'accounts'->'values'`)}), updated_at = now()
    where household_id = ${householdId}::uuid and definition->'accounts'->'values' ? ${fromId}
      ${how === "merged" ? sql`and definition->'accounts'->>'mode' = 'only'` : sql``}
  `);
  await tx.execute(sql`
    update retirement_plans set plan = jsonb_set(plan, '{accountIds}', ${swapped(sql`plan->'accountIds'`)}), updated_at = now()
    where household_id = ${householdId}::uuid and plan->'accountIds' ? ${fromId}
  `);
  await tx.execute(sql`
    update planned_bonuses set updated_at = now(), parts = (
      select jsonb_agg(case when e.p->>'kind' = 'debt' and e.p->>'id' = ${fromId} then jsonb_set(e.p, '{id}', to_jsonb(${toId}::text)) else e.p end order by e.at)
      from jsonb_array_elements(parts) with ordinality as e(p, at))
    where household_id = ${householdId}::uuid and parts @> ${JSON.stringify([{ kind: "debt", id: fromId }])}::jsonb
  `);
  await tx.update(recurringSeries).set({ accountId: toId }).where(eq(recurringSeries.accountId, fromId));
  await tx.update(importProfiles).set({ accountId: toId }).where(eq(importProfiles.accountId, fromId));
  const ruleRows = await tx
    .select({ id: rules.id, conditions: rules.conditions })
    .from(rules)
    .where(and(eq(rules.householdId, householdId), sql`${rules.conditions} -> 'accountIds' ? ${fromId}`));
  for (const r of ruleRows) {
    const c: RuleConditions = r.conditions;
    const ids = [...new Set((c.accountIds ?? []).map((id) => (id === fromId ? toId : id)))];
    await tx.update(rules).set({ conditions: { ...c, accountIds: ids } }).where(eq(rules.id, r.id));
  }
}

/** What people typed about an account, by its key in `accounts.metadata` (the other keys are the feed's own or per pair of accounts). */
const TYPED_DETAILS = ["card", "debt"];

/**
 * The settings only a person makes, from the account shown so far to the one taking its place: a card's limit and closing
 * day, a debt's terms (its own stay where the old one had none), "not a duplicate of", and typed fund costs.
 */
async function carryTypedSettings(tx: Tx, fromId: string, toId: string) {
  const keys = sql.join(
    TYPED_DETAILS.map((k) => sql`${k}`),
    sql`, `,
  );
  await tx.execute(sql`
    update accounts t set metadata = t.metadata
      || coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(f.metadata) e where e.key in (${keys})), '{}'::jsonb)
      || case when jsonb_typeof(f.metadata->'notDuplicateOf') = 'array' then jsonb_build_object('notDuplicateOf', (
          select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from (
            select jsonb_array_elements_text(f.metadata->'notDuplicateOf') as v
            union all
            select jsonb_array_elements_text(case when jsonb_typeof(t.metadata->'notDuplicateOf') = 'array' then t.metadata->'notDuplicateOf' else '[]'::jsonb end)
          ) x where v not in (${fromId}, ${toId})))
        else '{}'::jsonb end
    from accounts f where f.id = ${fromId}::uuid and t.id = ${toId}::uuid
  `);
  await tx.execute(sql`
    update holdings t set expense_ratio_ppm = f.expense_ratio_ppm
    from holdings f
    where f.account_id = ${fromId}::uuid and t.account_id = ${toId}::uuid and f.expense_ratio_ppm is not null and t.expense_ratio_ppm is null
      and (f.security_key = t.security_key or upper(f.ticker) = upper(t.ticker))
  `);
}

/**
 * The daily holdings shown so far go along like the daily balances, up to yesterday. Only to a feed that reports holdings:
 * one that sends just a balance would otherwise read as holdings that stopped moving (`finance/performance.ts`).
 */
async function carryHoldingHistory(tx: Tx, fromId: string, toId: string, today: string) {
  const [has] = await tx.execute<{ n: boolean }>(sql`select exists (select 1 from holdings where account_id = ${toId}::uuid) as n`);
  if (!has?.n) return;
  await tx.execute(sql`
    delete from holding_snapshots t where t.account_id = ${toId}::uuid and t.snapshot_date < ${today}::date
      and exists (select 1 from holding_snapshots f where f.account_id = ${fromId}::uuid and f.snapshot_date = t.snapshot_date)
  `);
  await tx.execute(sql`
    insert into holding_snapshots (account_id, security_key, snapshot_date, ticker, quantity, price, market_value_cents)
    select ${toId}::uuid, security_key, snapshot_date, ticker, quantity, price, market_value_cents
    from holding_snapshots where account_id = ${fromId}::uuid and snapshot_date < ${today}::date
  `);
}

/**
 * The imports into an account about to be deleted, to the one that holds their rows now: a row keeps its statement or file,
 * a card its closing days, and Undo still works. A statement day the other account's own import also recorded stays that
 * import's. A retirement plan's days count as the import's only where they arrived whole (every day's balance and the
 * holdings behind it); else just its balances are kept for Undo (`balances`).
 */
async function moveImports(tx: Tx, householdId: string, fromId: string, toId: string) {
  const batches = await tx
    .select({ id: importBatches.id, accountId: importBatches.accountId, details: importBatches.details })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.householdId, householdId),
        sql`(${importBatches.accountId} = ${fromId}::uuid or ${importBatches.details}->'accountIds' ? ${fromId} or ${importBatches.details}->'statement'->>'accountId' = ${fromId})`,
      ),
    );
  if (!batches.length) return;
  const own = await tx.execute<{ d: string }>(sql`
    select distinct jsonb_array_elements_text(details->'statement'->'dates') as d from import_batches
    where household_id = ${householdId}::uuid and undone_at is null and details->'statement'->>'accountId' = ${toId}
      and jsonb_typeof(details->'statement'->'dates') = 'array'
  `);
  const taken = new Set(own.map((r) => r.d));
  for (const b of batches) {
    const details: Record<string, unknown> = { ...b.details };
    if (Array.isArray(details.accountIds)) details.accountIds = [...new Set(details.accountIds.map((id) => (id === fromId ? toId : id)))];
    const statement = details.statement as { accountId?: string; dates?: string[] } | undefined;
    if (statement?.accountId === fromId) {
      details.statement = { ...statement, accountId: toId, dates: (statement.dates ?? []).filter((d) => !taken.has(d)) };
    }
    const plan = details.plan as PlanBatchDetails | undefined;
    if (b.accountId === fromId && plan?.from && plan.to) {
      const [whole] = await tx.execute<{ ok: boolean }>(sql`
        select bool_and(coalesce(s.source in ('priced', 'statement'), false) and coalesce(h.held, 0) = s.balance_cents) as ok
        from generate_series(${plan.from}::date, ${plan.to}::date, interval '1 day') g
        left join account_balance_snapshots s on s.account_id = ${toId}::uuid and s.snapshot_date = g::date
        left join (
          select snapshot_date, sum(market_value_cents) as held from holding_snapshots where account_id = ${toId}::uuid group by 1
        ) h on h.snapshot_date = g::date
      `);
      if (!whole?.ok) details.plan = { ...plan, from: "", to: "", keys: [], balances: { from: plan.from, to: plan.to } };
    }
    await tx
      .update(importBatches)
      .set({ accountId: b.accountId === fromId ? toId : b.accountId, details })
      .where(eq(importBatches.id, b.id));
  }
}

/** A transfer "pair" with both sides in one account (two feeds of it paired up) is no transfer. */
async function dissolveSelfTransfers(tx: Tx, accountId: string) {
  await tx.execute(sql`
    update transactions t set
      transfer_pair_id = null,
      is_transfer = t.is_transfer and t.transfer_user_set,
      needs_review = t.needs_review or (not t.transfer_user_set and t.category_id is null and not t.is_split),
      updated_at = now()
    from transactions o
    where t.account_id = ${accountId}::uuid and o.id = t.transfer_pair_id and o.account_id = t.account_id
  `);
}

/** Balance fields of whichever account reported most recently. */
function fresher(a: AccountRow, b: AccountRow): AccountRow {
  const ta = a.balanceUpdatedAt?.getTime() ?? 0;
  const tb = b.balanceUpdatedAt?.getTime() ?? 0;
  return tb > ta ? b : a;
}

/**
 * Fold account `from` (and any sources it had) into `into`. Transactions that both report are kept
 * once (user edits of either survive), the rest move over; balance history fills the kept account's
 * gaps; the group shows the freshest balance. `from` becomes a hidden source that keeps syncing.
 */
export async function foldAccountInto(
  tx: Tx,
  householdId: string,
  from: AccountRow,
  into: AccountRow,
  today: string,
): Promise<{ matched: number; moved: number; otherName: number; apart: number }> {
  const fromRows = await tx.select().from(transactions).where(eq(transactions.accountId, from.id));
  let matched = 0;
  let moved = 0;
  let otherName = 0;
  let apart = 0;

  if (fromRows.length) {
    const intoRows = await tx.select().from(transactions).where(eq(transactions.accountId, into.id));
    const intoByExt = new Map(intoRows.map((r) => [r.externalId, r]));
    const finalExt = (r: TxRow) => (isMergedExternalId(r.externalId) ? r.externalId : mergedExternalId(from.id, r.externalId));

    // A row whose final id already exists in the kept account (an earlier merge of the same feed) is that row.
    const pairs: [TxRow, TxRow][] = [];
    const rest: TxRow[] = [];
    const taken = new Set<string>();
    for (const r of fromRows) {
      const same = intoByExt.get(finalExt(r));
      if (same && !taken.has(same.id)) {
        pairs.push([r, same]);
        taken.add(same.id);
      } else rest.push(r);
    }
    const free = intoRows.filter((r) => !taken.has(r.id));
    const { matches: m, ...names } = matchTransactions(rest.map(asCandidate), free.map(asCandidate));
    ({ otherName, apart } = names);
    const freeById = new Map(free.map((r) => [r.id, r]));
    const unmatched: TxRow[] = [];
    rest.forEach((r, i) => {
      const id = m.get(i);
      if (id) pairs.push([r, freeById.get(id)!]);
      else unmatched.push(r);
    });

    for (const [a, was] of pairs) {
      // The kept row takes what a person did to the other copy when nobody touched it itself. It is a split, a transfer or in
      // a category, never two of them: a split a rule made gives way to what a person chose instead.
      const takes = !was.userModifiedAt && !!a.userModifiedAt;
      const chose = takes && ((a.transferUserSet && a.isTransfer) || (a.categorizedBy === "user" && (a.isSplit || !!a.categoryId)));
      if (chose && was.isSplit) await replaceSplits(tx, was.id, was.amountCents, []);
      const p = chose ? { ...was, isSplit: false } : was;
      const patch: Partial<TxInsert> = {};
      if (takes) {
        Object.assign(patch, {
          payee: a.payee,
          notes: a.notes,
          tags: a.tags,
          isExcluded: a.isExcluded,
          householdSplit: a.householdSplit,
          userModifiedAt: a.userModifiedAt,
          userModifiedBy: a.userModifiedBy,
          ...(p.isSplit
            ? { needsReview: p.needsReview && a.needsReview }
            : { categoryId: a.categoryId, categorizedBy: a.categorizedBy, needsReview: a.needsReview }),
        } satisfies Partial<TxInsert>);
        if (a.transferUserSet && !p.isSplit) {
          Object.assign(patch, { isTransfer: a.isTransfer, transferUserSet: true });
          if (!a.isTransfer && p.transferPairId) {
            await releasePartners(tx, [p.id]);
            patch.transferPairId = null;
          }
        }
      } else if (!p.categoryId && a.categoryId && !p.isSplit) {
        Object.assign(patch, { categoryId: a.categoryId, categorizedBy: a.categorizedBy, needsReview: a.needsReview });
      }
      const isTransfer = patch.isTransfer ?? p.isTransfer;
      const transferUserSet = patch.transferUserSet ?? p.transferUserSet;
      // Posted at one bank and still pending at the other: it is the row of the one that posted it.
      const posts = p.status === "pending" && a.status !== "pending";
      const becomes = posts && p.externalId !== finalExt(a);
      if (posts) Object.assign(patch, { status: a.status, date: a.date });
      if (becomes) {
        await keepAsLink(tx, p);
        Object.assign(patch, {
          externalId: finalExt(a),
          importBatchId: a.importBatchId,
          authorizedDate: a.authorizedDate ?? p.authorizedDate,
          rawDescription: a.rawDescription,
          merchantKey: a.merchantKey,
          providerCategory: a.providerCategory ?? p.providerCategory,
          rawPayload: a.rawPayload,
          ...(p.userModifiedAt || takes ? {} : { payee: a.payee }),
        } satisfies Partial<TxInsert>);
      }
      if ((patch.status ?? p.status) !== "pending" && (posts || a.status === "pending" || a.wasPending) && !p.wasPending) patch.wasPending = true;
      // A split follows to the kept row. When the kept row's amount differs, the parts follow it as they
      // do when a bank changes an amount (rescaled and flagged for review, or unsplit into the largest part).
      let followSplit: (typeof transactionSplits.$inferSelect)[] | null = null;
      // A split row is never a transfer: an automatic one is let go (a pair on both sides) before a split follows to the kept
      // row; one a person marked or linked stays, as does a category a person gave it, and the split doesn't follow.
      if (a.isSplit && !p.isSplit && !(isTransfer && transferUserSet) && (p.categorizedBy !== "user" || !p.categoryId)) {
        if (p.transferPairId) await releasePartners(tx, [p.id]);
        if (isTransfer) Object.assign(patch, { transferPairId: null, isTransfer: false });
        Object.assign(patch, { categorizedBy: a.categorizedBy, needsReview: a.needsReview });
        if (a.amountCents === p.amountCents) {
          await tx.update(transactionSplits).set({ transactionId: p.id }).where(eq(transactionSplits.transactionId, a.id));
          patch.isSplit = true;
        } else {
          followSplit = (await loadSplitParts(tx, [a.id])).get(a.id) ?? null;
        }
      }
      if (p.isSplit || patch.isSplit) patch.categoryId = null;
      if (a.transferPairId && a.transferPairId !== p.id) {
        // The pair follows only to a row it still fits (a row matched by its id alone may differ): not paired already,
        // the same amount and currency, posted, not split, and not called "no transfer" by a person. Otherwise the partner is let go.
        const pairedNow = patch.transferPairId !== undefined ? patch.transferPairId : p.transferPairId;
        const fits =
          !pairedNow &&
          !(transferUserSet && !isTransfer) &&
          p.amountCents === a.amountCents &&
          p.currency === a.currency &&
          (patch.status ?? p.status) !== "pending" &&
          !p.isSplit &&
          !patch.isSplit &&
          !followSplit;
        if (fits) {
          Object.assign(patch, { transferPairId: a.transferPairId, isTransfer: true, transferUserSet: transferUserSet || a.transferUserSet, needsReview: false });
          await tx.update(transactions).set({ transferPairId: p.id }).where(eq(transactions.id, a.transferPairId));
        } else {
          await releasePartners(tx, [a.id]);
        }
      }
      if (Object.keys(patch).length) await tx.update(transactions).set({ ...patch, updatedAt: new Date() }).where(eq(transactions.id, p.id));
      if (followSplit?.length) await applySplitParts(tx, p.id, p.amountCents, followSplit);
      const reported = becomes || p.externalId === finalExt(a) ? null : rowReport(a);
      await tx
        .update(transactionAliases)
        .set({ transactionId: p.id, ...(reported ? { reported: sql`coalesce(${transactionAliases.reported}, ${JSON.stringify(reported)}::jsonb)` } : {}) })
        .where(eq(transactionAliases.transactionId, a.id));
      // Its receipts move to the kept row (one already there with the same file goes with this row).
      await tx
        .update(transactionReceipts)
        .set({ transactionId: p.id })
        .where(
          and(
            eq(transactionReceipts.transactionId, a.id),
            sql`${transactionReceipts.sha256} not in (select sha256 from transaction_receipts where transaction_id = ${p.id}::uuid)`,
          ),
        );
      await moveRefunds(tx, a.id, p.id);
      if (!isMergedExternalId(a.externalId)) {
        await tx
          .insert(transactionAliases)
          .values({ accountId: from.id, externalId: a.externalId, transactionId: p.id, householdId, reported, importBatchId: becomes ? null : a.importBatchId })
          .onConflictDoUpdate({
            target: [transactionAliases.accountId, transactionAliases.externalId],
            set: { transactionId: p.id, reported, importBatchId: becomes ? null : a.importBatchId },
          });
      }
    }
    for (const ids of chunk(pairs.map(([a]) => a.id))) await tx.delete(transactions).where(inArray(transactions.id, ids));
    matched = pairs.length;

    for (const ids of chunk(unmatched.map((r) => r.id))) {
      await tx.execute(sql`
        update transactions set
          account_id = ${into.id}::uuid,
          external_id = case when external_id like 'merge:%' then external_id else ${`merge:${from.id}:`} || external_id end,
          updated_at = now()
        where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      `);
    }
    const aliasRows = unmatched
      .filter((r) => !isMergedExternalId(r.externalId))
      .map((r) => ({ accountId: from.id, externalId: r.externalId, transactionId: r.id, householdId }));
    for (const rows of chunk(aliasRows)) {
      await tx
        .insert(transactionAliases)
        .values(rows)
        .onConflictDoUpdate({ target: [transactionAliases.accountId, transactionAliases.externalId], set: { transactionId: sql`excluded.transaction_id` } });
    }
    moved = unmatched.length;
    await dissolveSelfTransfers(tx, into.id);
  }

  const note = await mergeNote(tx, from, into, today);
  // History: the kept account's own days win, the duplicate fills the gaps.
  await tx.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source, updated_at)
    select ${into.id}::uuid, snapshot_date, balance_cents, source, now() from account_balance_snapshots
    where account_id = ${from.id}::uuid and source <> 'derived'
    on conflict (account_id, snapshot_date) do update set balance_cents = excluded.balance_cents, source = excluded.source, updated_at = now()
    where account_balance_snapshots.source = 'derived'
  `);

  const best = fresher(into, from);
  if (best.id === from.id) {
    await tx
      .update(accounts)
      .set({
        currentBalanceCents: from.currentBalanceCents,
        availableBalanceCents: from.availableBalanceCents,
        creditLimitCents: into.creditLimitCents ?? from.creditLimitCents,
        balanceUpdatedAt: from.balanceUpdatedAt,
        updatedAt: new Date(),
      })
      .where(eq(accounts.id, into.id));
    await upsertAccountSnapshot(tx, into.id, today, from.currentBalanceCents);
  }

  await repointAccountReferences(tx, householdId, from.id, into.id, "merged");
  // Feeds that were merged into it come along; what they noted was about that account.
  await tx.update(accounts).set({ mergedIntoId: into.id, metadata: WITHOUT_NOTE, updatedAt: new Date() }).where(eq(accounts.mergedIntoId, from.id));
  await tx
    .update(accounts)
    .set({ mergedIntoId: into.id, metadata: sql`${accounts.metadata} || ${JSON.stringify({ merged: note })}::jsonb`, updatedAt: new Date() })
    .where(eq(accounts.id, from.id));
  await closeMergedFeeds(tx, into.id);
  return { matched, moved, otherName, apart };
}

/** On a merged feed (`metadata.merged`): when it was merged and what the kept account said of itself then, for the day it is taken out again. */
interface MergeNote {
  /** The merge's time in the database, which the days it filled in carry. */
  at: string;
  day: string;
  /** The feed's balance then. */
  theirs: number;
  /** The kept account's own balance, as its bank last gave it. */
  own: { cents: number; available: number | null; limit: number | null; at: string | null; day: [cents: number, source: string] | null };
}
const WITHOUT_NOTE = sql`${accounts.metadata} - 'merged'`;
const noteOf = (a: AccountRow) => (a.metadata?.merged as MergeNote | undefined) ?? null;

async function mergeNote(tx: Tx, from: AccountRow, into: AccountRow, today: string): Promise<MergeNote> {
  const [{ at }] = await tx.execute<{ at: string }>(sql`select now()::text as at`);
  const note = { at, day: today, theirs: from.currentBalanceCents };
  // What it shows now may be another merged feed's: that one noted what it had said itself.
  const sources = await tx.select().from(accounts).where(eq(accounts.mergedIntoId, into.id));
  const giver = sources.find((f) => noteOf(f) && showsBalanceOf(into, f));
  if (giver) return { ...note, own: noteOf(giver)!.own };
  const [day] = await tx
    .select({ cents: accountBalanceSnapshots.balanceCents, source: accountBalanceSnapshots.source })
    .from(accountBalanceSnapshots)
    .where(and(eq(accountBalanceSnapshots.accountId, into.id), eq(accountBalanceSnapshots.snapshotDate, today), ne(accountBalanceSnapshots.source, "derived")));
  return {
    ...note,
    own: { cents: into.currentBalanceCents, available: into.availableBalanceCents, limit: into.creditLimitCents, at: into.balanceUpdatedAt?.toISOString() ?? null, day: day ? [day.cents, day.source] : null },
  };
}
/** The account's current balance is the one this feed reported. */
const showsBalanceOf = (a: AccountRow, feed: AccountRow) =>
  !!feed.balanceUpdatedAt && a.balanceUpdatedAt?.getTime() === feed.balanceUpdatedAt.getTime() && a.currentBalanceCents === feed.currentBalanceCents;

/**
 * A feed leaves with the balances it brought: the days the merge filled in with its own go, and if the two said different things when
 * they were merged (two accounts after all, or one far behind), so do the days since that hold its balance; the current one is what the
 * kept account's own bank said last. A feed that stays fills in the days it has. Feeds merged by an older version noted nothing: theirs stay.
 */
async function takeBalancesBack(tx: Tx, source: AccountRow) {
  const note = noteOf(source);
  const [kept] = await tx.select().from(accounts).where(eq(accounts.id, source.mergedIntoId!)).for("update");
  if (!note || !kept) return;
  const differed = note.theirs !== note.own.cents;
  await tx.execute(sql`
    delete from account_balance_snapshots k using account_balance_snapshots f
    where k.account_id = ${kept.id}::uuid and f.account_id = ${source.id}::uuid
      and f.snapshot_date = k.snapshot_date and f.balance_cents = k.balance_cents and k.source <> 'derived'
      and ((k.snapshot_date < ${note.day}::date and k.updated_at = ${note.at}::timestamptz)
        ${differed ? sql`or (k.snapshot_date >= ${note.day}::date and k.source in ('sync', 'cron'))` : sql``})`);
  await tx.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source, updated_at)
    select distinct on (b.snapshot_date) ${kept.id}::uuid, b.snapshot_date, b.balance_cents, b.source, (f.metadata->'merged'->>'at')::timestamptz
    from accounts f join account_balance_snapshots b on b.account_id = f.id and b.source <> 'derived' and b.snapshot_date < (f.metadata->'merged'->>'day')::date
    where f.merged_into_id = ${kept.id}::uuid and f.id <> ${source.id}::uuid
    order by b.snapshot_date, f.created_at, f.id
    on conflict (account_id, snapshot_date) do update set balance_cents = excluded.balance_cents, source = excluded.source, updated_at = excluded.updated_at
    where account_balance_snapshots.source = 'derived'`);
  if (!differed) return;
  if (note.own.day) {
    await tx
      .insert(accountBalanceSnapshots)
      .values({ accountId: kept.id, snapshotDate: note.day, balanceCents: note.own.day[0], source: note.own.day[1] })
      .onConflictDoNothing();
  }
  if (!showsBalanceOf(kept, source)) return;
  await tx
    .update(accounts)
    .set({
      currentBalanceCents: note.own.cents,
      availableBalanceCents: note.own.available,
      balanceUpdatedAt: note.own.at ? new Date(note.own.at) : null,
      ...(note.own.limit === null && kept.creditLimitCents === source.creditLimitCents ? { creditLimitCents: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(accounts.id, kept.id));
}

/** The shared row's split fits the feed's own version of it: the same amount, and not somebody else's name. */
const keepsSplit = (r: TxRow, said: FeedReport | null) => !said || (said.amountCents === r.amountCents && !differentNames(said.merchantKey, r.merchantKey));

/**
 * A feed's copy of a row it shared, as the feed had it: its own date, amount and wording. The category, notes and the rest that
 * people gave the shared row come along, unless the feed's name says it was somebody else's charge after all: then it is
 * the feed's row alone, to be reviewed.
 */
function asReported(r: TxRow, said: FeedReport): Partial<TxInsert> {
  const facts = {
    date: said.date,
    authorizedDate: said.authorizedDate,
    amountCents: said.amountCents,
    currency: said.currency,
    rawDescription: said.description,
    merchantKey: said.merchantKey || null,
    status: said.pending ? ("pending" as const) : r.status === "pending" ? ("posted" as const) : r.status,
    wasPending: r.wasPending && !said.pending,
    rawPayload: null,
  };
  const unsplit = r.isSplit && !keepsSplit(r, said) ? { isSplit: false, categoryId: null, categorizedBy: "none" as const, needsReview: true } : {};
  if (!differentNames(said.merchantKey, r.merchantKey)) return { ...facts, ...unsplit };
  return {
    ...facts,
    payee: said.payee,
    categoryId: null,
    categorizedBy: "none",
    notes: null,
    tags: [],
    isTransfer: false,
    transferUserSet: false,
    isExcluded: false,
    isSplit: false,
    householdSplit: null,
    needsReview: true,
    userModifiedAt: null,
    userModifiedBy: null,
  };
}

/**
 * Take a source back out of its group: the rows it created move back with their own ids; rows it
 * shares with another feed stay and it gets its own copy (with the same category, notes and splits),
 * so it shows its full history again as a separate account. What comes back was written on the account it was merged into, so
 * it is never open to more people than that one: personal when it is, and each member at the lower of the two levels.
 */
export async function unfoldAccount(tx: Tx, householdId: string, source: AccountRow): Promise<{ restored: number; personal: boolean }> {
  const personal = await narrowToKept(tx, source);
  // Rows another feed made and left behind when it was unmerged first: this one is the last to report them, so they leave with it.
  const orphans = await tx.execute<{ id: string }>(sql`
    select t.id::text as id from transaction_aliases a join transactions t on t.id = a.transaction_id
    where a.account_id = ${source.id}::uuid and t.reconciliation_id is null
      and t.external_id like 'merge:%' and t.external_id not like ${`merge:${source.id}:%`}
      and not exists (select 1 from transaction_aliases o where o.transaction_id = t.id and o.account_id <> a.account_id)
    order by t.id`);
  for (const part of chunk([...orphans])) await handOverShared(tx, part.map((r) => r.id));
  const links = await tx
    .select({ externalId: transactionAliases.externalId, reported: transactionAliases.reported, importBatchId: transactionAliases.importBatchId, row: transactions })
    .from(transactionAliases)
    .innerJoin(transactions, eq(transactions.id, transactionAliases.transactionId))
    .where(eq(transactionAliases.accountId, source.id));
  const ids = links.map((l) => l.row.id);
  const sharedWith = new Set<string>();
  for (const part of chunk(ids)) {
    const rows = await tx
      .select({ id: transactionAliases.transactionId })
      .from(transactionAliases)
      .where(and(inArray(transactionAliases.transactionId, part), ne(transactionAliases.accountId, source.id)));
    for (const r of rows) sharedWith.add(r.id);
  }

  const moveBack: { id: string; externalId: string }[] = [];
  const copies: { ext: string; row: TxRow; reported: FeedReport | null; importBatchId: string | null }[] = [];
  for (const l of links) {
    const own = l.row.externalId === mergedExternalId(source.id, l.externalId);
    // A row of a locked statement stays where it is (the statement still adds up); the feed gets a copy.
    if (own && !sharedWith.has(l.row.id) && !l.row.reconciliationId) moveBack.push({ id: l.row.id, externalId: l.externalId });
    else copies.push({ ext: l.externalId, row: l.row, reported: l.reported, importBatchId: own ? l.row.importBatchId : l.importBatchId });
  }

  await tx.delete(transactionAliases).where(eq(transactionAliases.accountId, source.id));
  for (const part of chunk(moveBack)) {
    for (const m of part) {
      await tx
        .update(transactions)
        .set({ accountId: source.id, externalId: m.externalId, updatedAt: new Date() })
        .where(eq(transactions.id, m.id));
    }
  }
  for (const part of chunk(copies, 200)) {
    const inserted = await tx
      .insert(transactions)
      .values(
        part.map(({ ext, row: r, reported, importBatchId }) => ({
          householdId,
          accountId: source.id,
          externalId: ext,
          importBatchId,
          date: r.date,
          authorizedDate: r.authorizedDate,
          amountCents: r.amountCents,
          currency: r.currency,
          rawDescription: r.rawDescription,
          payee: r.payee,
          merchantKey: r.merchantKey,
          categoryId: r.categoryId,
          notes: r.notes,
          tags: r.tags,
          status: r.status,
          wasPending: r.wasPending,
          isTransfer: r.transferUserSet ? r.isTransfer : false,
          transferUserSet: r.transferUserSet,
          isExcluded: r.isExcluded,
          needsReview: r.needsReview,
          isSplit: r.isSplit,
          householdSplit: r.householdSplit,
          categorizedBy: r.categorizedBy,
          providerCategory: r.providerCategory,
          userModifiedAt: r.userModifiedAt,
          userModifiedBy: r.userModifiedBy,
          rawPayload: r.rawPayload,
          ...(reported ? asReported(r, reported) : {}),
        })),
      )
      .onConflictDoNothing()
      .returning({ id: transactions.id, externalId: transactions.externalId });
    const newIdByExt = new Map(inserted.map((r) => [r.externalId, r.id]));
    const splitParents = part.filter((c) => c.row.isSplit && keepsSplit(c.row, c.reported) && newIdByExt.has(c.ext));
    if (splitParents.length) {
      const splits = await tx
        .select()
        .from(transactionSplits)
        .where(inArray(transactionSplits.transactionId, splitParents.map((c) => c.row.id)));
      const newParent = new Map(splitParents.map((c) => [c.row.id, newIdByExt.get(c.ext)!]));
      if (splits.length) {
        await tx.insert(transactionSplits).values(
          splits.map((s) => ({
            transactionId: newParent.get(s.transactionId)!,
            categoryId: s.categoryId,
            amountCents: s.amountCents,
            memo: s.memo,
            householdSplit: s.householdSplit,
            sortOrder: s.sortOrder,
          })),
        );
      }
    }
  }

  // What only this feed had posted, and those that stay still call pending, is their pending charge again.
  for (const part of chunk(copies.filter((c) => c.row.externalId === mergedExternalId(source.id, c.ext) && !c.row.reconciliationId).map((c) => c.row.id))) {
    const waiting = await tx
      .select({ id: transactionAliases.transactionId })
      .from(transactionAliases)
      .where(inArray(transactionAliases.transactionId, part))
      .groupBy(transactionAliases.transactionId)
      .having(sql`bool_and(coalesce(${transactionAliases.reported}->>'pending', 'false') = 'true')`);
    await handOverShared(tx, waiting.map((w) => w.id));
  }

  await takeBalancesBack(tx, source);
  await tx.update(accounts).set({ mergedIntoId: null, metadata: WITHOUT_NOTE, updatedAt: new Date() }).where(eq(accounts.id, source.id));
  return { restored: moveBack.length + copies.length, personal };
}

/** Before a feed leaves its group: its sharing becomes the stricter of its own and the kept account's. Whether it is personal now. */
async function narrowToKept(tx: Tx, source: AccountRow): Promise<boolean> {
  if (!source.mergedIntoId) return source.visibility === "personal";
  await closeMergedFeeds(tx, source.mergedIntoId);
  const [now] = await tx.select({ visibility: accounts.visibility }).from(accounts).where(eq(accounts.id, source.id));
  return now?.visibility === "personal";
}

/**
 * Make `source` the visible account of its group in place of `primary` (also used before the
 * primary's connection is removed, so the group's history survives on a feed that remains). The
 * new primary takes over the old one's transactions, history, name, sharing and settings.
 */
export async function promoteSource(tx: Tx, householdId: string, primary: AccountRow, source: AccountRow, today: string) {
  // The old primary's own rows become its rows as a source; the new primary's become plain again.
  await tx.execute(sql`
    insert into transaction_aliases (account_id, external_id, transaction_id, household_id)
    select ${primary.id}::uuid, external_id, id, household_id from transactions
    where account_id = ${primary.id}::uuid and external_id not like 'merge:%'
    on conflict (account_id, external_id) do update set transaction_id = excluded.transaction_id
  `);
  await tx.execute(sql`
    delete from transaction_aliases a using transactions t
    where a.account_id = ${source.id}::uuid and t.id = a.transaction_id
      and t.external_id = ${`merge:${source.id}:`} || a.external_id
  `);
  // Rows of locked statements move with their statements (`repointAccountReferences` below).
  await movingLockedRows(tx, () =>
    tx.execute(sql`
      update transactions set
        account_id = ${source.id}::uuid,
        external_id = case
          when external_id like ${`merge:${source.id}:%`} then substr(external_id, ${`merge:${source.id}:`.length + 1})
          when external_id like 'merge:%' then external_id
          else ${`merge:${primary.id}:`} || external_id
        end,
        updated_at = now()
      where account_id = ${primary.id}::uuid
    `),
  );

  // The group's history is what was shown: the old primary's days replace the source's own.
  await tx.execute(sql`
    insert into account_balance_snapshots (account_id, snapshot_date, balance_cents, source)
    select ${source.id}::uuid, snapshot_date, balance_cents, source from account_balance_snapshots
    where account_id = ${primary.id}::uuid and source <> 'derived'
    on conflict (account_id, snapshot_date) do update set balance_cents = excluded.balance_cents, source = excluded.source, updated_at = now()
  `);

  const best = fresher(source, primary);
  await tx
    .update(accounts)
    .set({
      mergedIntoId: null,
      customName: primary.customName ?? source.customName,
      accountClass: primary.accountClass,
      visibility: primary.visibility,
      isHidden: primary.isHidden,
      isArchived: primary.isArchived,
      includeInNetWorth: primary.includeInNetWorth,
      countInCashFlow: primary.countInCashFlow,
      sortOrder: primary.sortOrder,
      currentBalanceCents: best.currentBalanceCents,
      availableBalanceCents: best.availableBalanceCents,
      creditLimitCents: source.creditLimitCents ?? primary.creditLimitCents,
      balanceUpdatedAt: best.balanceUpdatedAt,
      updatedAt: new Date(),
    })
    .where(eq(accounts.id, source.id));
  await upsertAccountSnapshot(tx, source.id, today, best.currentBalanceCents);
  await carryTypedSettings(tx, primary.id, source.id);
  await carryHoldingHistory(tx, primary.id, source.id, today);

  // Same sharing: the old primary's member rows and no others (the owner already owns both).
  const members = await tx.select().from(accountMembers).where(nonOwnerMembers(primary.id));
  await tx.delete(accountMembers).where(nonOwnerMembers(source.id));
  for (const mbr of members) {
    await tx
      .insert(accountMembers)
      .values({ accountId: source.id, userId: mbr.userId, accessLevel: mbr.accessLevel })
      .onConflictDoUpdate({
        target: [accountMembers.accountId, accountMembers.userId],
        set: { accessLevel: mbr.accessLevel },
        setWhere: ne(accountMembers.accessLevel, "owner"),
      });
  }

  await repointAccountReferences(tx, householdId, primary.id, source.id, "replaced");
  await tx
    .update(accounts)
    .set({ mergedIntoId: source.id, updatedAt: new Date() })
    .where(and(eq(accounts.mergedIntoId, primary.id), ne(accounts.id, source.id)));
  await tx.update(accounts).set({ mergedIntoId: source.id, updatedAt: new Date() }).where(eq(accounts.id, primary.id));
  // The history is one now: nobody can say any more which feed brought what.
  await tx.update(accounts).set({ metadata: WITHOUT_NOTE }).where(or(eq(accounts.id, source.id), eq(accounts.mergedIntoId, source.id)));
  await closeMergedFeeds(tx, source.id);
}

/**
 * Before a connection is removed: each of its accounts that is the visible account of a group with a
 * feed in another connection hands the group to the freshest such feed, so nothing is lost. What still names one of its
 * accounts whose group lives on (imports above all, which would be deleted with it) goes to the account shown.
 */
export async function handOverGroupsOf(tx: Tx, householdId: string, connectionId: string, today: string): Promise<number> {
  const primaries = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.connectionId, connectionId), isNull(accounts.mergedIntoId)));
  let n = 0;
  for (const p of primaries) {
    const sources = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.mergedIntoId, p.id), ne(accounts.connectionId, connectionId)));
    if (!sources.length) continue;
    const next = sources.reduce((a, b) => fresher(a, b));
    await promoteSource(tx, householdId, p, next, today);
    n++;
  }
  const kept = alias(accounts, "kept");
  const leaving = await tx
    .select({ id: accounts.id, into: kept.id })
    .from(accounts)
    .innerJoin(kept, eq(kept.id, accounts.mergedIntoId))
    .where(and(eq(accounts.connectionId, connectionId), ne(kept.connectionId, connectionId)));
  for (const a of leaving) {
    await repointAccountReferences(tx, householdId, a.id, a.into, "replaced");
    await moveImports(tx, householdId, a.id, a.into);
  }
  return n;
}
