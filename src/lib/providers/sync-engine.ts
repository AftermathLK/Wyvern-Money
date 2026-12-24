import { and, asc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { db, type Tx } from "@/lib/db";
import { setActor } from "@/lib/db/actor";
import { logHeldChange } from "@/lib/finance/history-log";
import {
  accountMembers,
  accounts,
  connections,
  holdings,
  households,
  rules,
  syncLogs,
  transactionAliases,
  transactionReceipts,
  transactions,
  type SyncStatus,
  type SyncTrigger,
} from "@/lib/db/schema";
import type { ConnectionSettings } from "@/lib/db/schema/types";
import { addDays, todayISO } from "@/lib/dates";
import { currencyCode } from "@/lib/money";
import { categorize, loadCategorizationContext } from "@/lib/finance/categorize";
import { normalizeMerchant } from "@/lib/finance/merchant";
import type { PlannedPart } from "@/lib/finance/rule-split";
import { applySplitParts, carrySplitTo, insertPlannedSplits, loadSplitParts, replaceSplits } from "@/lib/finance/splits";
import { notify } from "@/lib/notify/engine";
import { afterSyncAlerts } from "@/lib/notify/jobs";
import { reviewWithAiAfterSync } from "@/lib/ai/categorizer";
import { connectionBalanceAccounts, rebuildDerivedBalances } from "@/lib/finance/balance-history";
import { detectTransfers, dissolvePairsOf, releasePartners } from "@/lib/finance/transfers";
import { matchTransactions, MERGE_MATCH_WINDOW_DAYS, reportOf, sameReport, type FeedReport } from "@/lib/finance/feed-match";
import { asCandidate, handOverShared, keepAsLink, lockAccountGroups, mergedExternalId, namesSeenTogether, rowsOfOtherFeeds, sharedRows, withRemovedFeeds } from "@/lib/finance/merge";
import { lockTransactionRows } from "@/lib/finance/row-locks";
import { combineHoldings } from "./combine-holdings";
import { connectionCredentialsAad, resolveProviderConfig } from "./config";
import { requireKeyHolder } from "./key-holder";
import { PROVIDER_META } from "./meta";
import { getAdapter } from "./registry";
import { settlePending, storedPending } from "./pending";
import { snapshotConnection, upsertAccountSnapshot } from "./snapshots";
import { scheduledSyncDue } from "./sync-schedule";
import {
  ProviderError,
  type ConnectionContext,
  type NormalizedTransaction,
  type ProviderErrorCode,
  type SyncResult,
} from "./types";
import { moveRefunds } from "@/lib/finance/refund-carry";
import { loggableError } from "@/lib/log-error";

/**
 * Provider-agnostic sync pipeline:
 *   decrypt -> adapter.syncConnection -> (one DB transaction) upsert accounts / transactions /
 *   holdings + today's snapshots -> transfer detection -> connection status + sync_logs.
 * Syncs for the same connection are serialized in-process (single app container by design).
 */

const g = globalThis as unknown as { __dmSyncRunning?: Set<string> };
const running = (g.__dmSyncRunning ??= new Set<string>());

type ConnectionRow = typeof connections.$inferSelect;
type AccountRow = typeof accounts.$inferSelect;
type TxRow = typeof transactions.$inferSelect;

export interface SyncSummary {
  status: SyncStatus;
  message: string;
  logId?: string;
  accounts: number;
  added: number;
  updated: number;
  removed: number;
  holdings: number;
  transfersDetected: number;
  warnings: string[];
  /** Set when the sync failed with a provider error. */
  errorCode?: ProviderErrorCode;
}

interface SyncOptions {
  trigger: SyncTrigger;
  userId?: string | null;
  fullResync?: boolean;
  /** The caller retries a network failure, so that first failure sends no notification. */
  quietNetworkError?: boolean;
}

const emptySummary = (status: SyncStatus, message: string): SyncSummary => ({
  status,
  message,
  accounts: 0,
  added: 0,
  updated: 0,
  removed: 0,
  holdings: 0,
  transfersDetected: 0,
  warnings: [],
});

function chunk<T>(arr: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function isSyncRunning(connectionId: string) {
  return running.has(connectionId);
}

export async function runConnectionSync(connectionId: string, opts: SyncOptions): Promise<SyncSummary> {
  if (running.has(connectionId)) return emptySummary("skipped", "A sync is already running for this connection.");
  running.add(connectionId);
  try {
    return await syncInner(connectionId, opts);
  } finally {
    running.delete(connectionId);
  }
}

async function syncInner(connectionId: string, opts: SyncOptions): Promise<SyncSummary> {
  const conn = await db.query.connections.findFirst({ where: eq(connections.id, connectionId) });
  if (!conn) return emptySummary("error", "Connection not found.");
  if (conn.status === "disabled") return emptySummary("skipped", "Connection is disabled.");
  if (opts.trigger === "scheduled" && (conn.settings as ConnectionSettings)?.scheduledSyncEnabled === false) {
    return emptySummary("skipped", "Scheduled syncing is off.");
  }
  const household = await db.query.households.findFirst({ where: eq(households.id, conn.householdId) });
  const timezone = household?.timezone ?? "UTC";
  const today = todayISO(timezone);
  const startedAt = Date.now();

  const [log] = await db
    .insert(syncLogs)
    .values({ connectionId: conn.id, householdId: conn.householdId, triggeredByUserId: opts.userId ?? null, trigger: opts.trigger })
    .returning({ id: syncLogs.id });

  const adapter = getAdapter(conn.provider);
  let credentials: Record<string, unknown> = {};
  // Requests the adapter already spent; still counted against the daily quota if saving fails.
  let requestsSpent = 0;
  /** The provider had asked for a new sign-in; whether it let this sync in. */
  const signInAsked = conn.status === "reauth_required";
  let letIn = false;
  try {
    const { config } = await resolveProviderConfig(conn.householdId, conn.provider);
    if (PROVIDER_META[conn.provider].requiresHouseholdConfig && !config) {
      throw new ProviderError(`${PROVIDER_META[conn.provider].name} is not configured for this household.`, "config");
    }
    const providerConfig = adapter.configSchema && config ? adapter.configSchema.parse(config) : (config ?? {});
    credentials = conn.encryptedCredentials
      ? decryptJson<Record<string, unknown>>(conn.encryptedCredentials, connectionCredentialsAad(conn.id))
      : {};
    const parsedCreds = adapter.credentialsSchema.parse(credentials);
    await requireKeyHolder({ householdId: conn.householdId, provider: conn.provider, userId: conn.userId, credentials: parsedCreds, syncing: true });
    const knownAccounts = await db
      .select({
        id: accounts.id,
        externalId: accounts.externalId,
        accountClass: accounts.accountClass,
        currentBalanceCents: accounts.currentBalanceCents,
        name: accounts.name,
        metadata: accounts.metadata,
      })
      .from(accounts)
      .where(eq(accounts.connectionId, conn.id));
    const pendingSince = new Map<string, string>();
    for (const p of await storedPending(db, knownAccounts.map((a) => a.id))) {
      const first = pendingSince.get(p.accountId);
      if (!first || p.date < first) pendingSince.set(p.accountId, p.date);
    }

    const ctx: ConnectionContext = {
      connectionId: conn.id,
      householdId: conn.householdId,
      userId: conn.userId,
      timezone,
      credentials: parsedCreds,
      providerConfig,
      cursor: conn.syncCursor,
      lastSuccessAt: conn.lastSuccessAt,
      environment: conn.environment,
      settings: (conn.settings ?? {}) as ConnectionSettings,
      metadata: conn.metadata ?? {},
      rateLimit: { date: conn.rateLimitDate, count: conn.rateLimitCount },
      knownAccounts: knownAccounts.map(({ id, ...a }) => ({ ...a, pendingSince: pendingSince.get(id) ?? null })),
    };

    const result = await adapter.syncConnection(ctx, { trigger: opts.trigger, fullResync: opts.fullResync, today });
    requestsSpent = result.requestsUsed ?? 0;
    letIn = true;
    // Keep the ledger, derived data, and provider checkpoint in the same commit.
    const { stats, status, transfersDetected } = await db.transaction(async (tx) => {
      const stats = await persistResult(tx, conn, result, today);
      const earliest = result.transactions.reduce((min, t) => (t.date < min ? t.date : min), addDays(today, -14));
      const synced = await connectionBalanceAccounts(tx, conn.id);
      const transfersDetected = await detectTransfers(tx, conn.householdId, { since: addDays(earliest, -3), accounts: synced });
      await rebuildDerivedBalances(tx, synced);
      const status: SyncStatus = result.warnings.length || stats.warnings.length ? "partial" : "success";
      await tx
        .update(connections)
        .set({
          status: "active",
          lastSyncedAt: new Date(),
          lastSuccessAt: new Date(),
          lastError: null,
          ...(result.nextCursor !== undefined ? { syncCursor: result.nextCursor } : {}),
          ...(result.updatedCredentials
            ? { encryptedCredentials: encryptJson({ ...credentials, ...result.updatedCredentials }, connectionCredentialsAad(conn.id)) }
            : {}),
          ...(result.institution?.id && !conn.institutionId ? { institutionId: result.institution.id } : {}),
          ...(result.institution?.name && !conn.institutionName ? { institutionName: result.institution.name } : {}),
          ...quotaUpdate(conn, today, result.requestsUsed ?? 0),
        })
        .where(eq(connections.id, conn.id));
      return { stats, status, transfersDetected };
    });

    const durationMs = Date.now() - startedAt;
    await db
      .update(syncLogs)
      .set({
        status,
        finishedAt: new Date(),
        durationMs,
        accountsSynced: stats.accounts,
        transactionsAdded: stats.added,
        transactionsUpdated: stats.updated,
        transactionsRemoved: stats.removed,
        holdingsSynced: stats.holdings,
        warnings: [...result.warnings, ...stats.warnings].slice(0, 50),
      })
      .where(eq(syncLogs.id, log.id));

    // Told to sign in again before: that's no longer needed.
    if (signInAsked && opts.trigger === "scheduled") {
      await notify({
        householdId: conn.householdId,
        userIds: [conn.userId],
        type: "sync_complete",
        severity: "success",
        title: `${conn.displayName}: syncing again`,
        body: "It had asked for a new sign-in. The last scheduled sync worked without one, so there's nothing to do.",
        url: "/accounts",
        dedupeKey: `connection-back:${conn.id}:${today}`,
        gate: "notifyConnectionErrors",
      }).catch((err) => console.error("[sync] could not send connection-restored notification", loggableError(err)));
    }

    // Alerts for the new rows right away instead of at the next notifications tick.
    if (stats.added > 0) {
      afterSyncAlerts(conn.householdId);
      void reviewWithAiAfterSync(conn.householdId, new Date(startedAt));
    }

    return {
      status,
      logId: log.id,
      message: `Synced ${stats.accounts} account${stats.accounts === 1 ? "" : "s"}: ${stats.added} new, ${stats.updated} updated.`,
      ...stats,
      transfersDetected,
      warnings: [...result.warnings, ...stats.warnings],
    };
  } catch (err) {
    const pe = err instanceof ProviderError ? err : new ProviderError(internalErrorMessage(err), "provider");
    if (!(err instanceof ProviderError)) console.error(`[sync] ${conn.provider} ${conn.id} failed (log ${log.id})`, loggableError(err));
    const skipped = pe.code === "rate_limit";
    // Out of reach, or trouble at the provider: that says nothing about the sign-in it asked for, which stays what the person has to do.
    const stillAsked = signInAsked && !letIn && pe.code !== "config";
    await db
      .update(connections)
      .set({
        lastSyncedAt: new Date(),
        ...(skipped || (stillAsked && !pe.reauthRequired)
          ? {}
          : { status: pe.reauthRequired ? ("reauth_required" as const) : ("error" as const), lastError: pe.message.slice(0, 1000) }),
        ...quotaUpdate(conn, today, pe.requestsUsed || requestsSpent),
      })
      .where(and(eq(connections.id, conn.id),
        sql`${connections.syncCursor} is not distinct from ${conn.syncCursor}`,
        sql`date_trunc('milliseconds', ${connections.lastSuccessAt}) is not distinct from ${conn.lastSuccessAt?.toISOString() ?? null}::timestamptz`));
    await db
      .update(syncLogs)
      .set({ status: skipped ? "skipped" : "error", finishedAt: new Date(), durationMs: Date.now() - startedAt, error: pe.message.slice(0, 2000) })
      .where(eq(syncLogs.id, log.id));
    // A scheduled retry of a sign-in already asked for has nothing new to say.
    if (!skipped && !(opts.quietNetworkError && pe.code === "network") && !(stillAsked && opts.trigger === "scheduled")) {
      // Connection errors go to the person who linked the connection only (its free-text
      // provider message may mention their personal accounts).
      await notify({
        householdId: conn.householdId,
        userIds: [conn.userId],
        type: "connection_error",
        severity: pe.reauthRequired ? "critical" : "warning",
        title: `${conn.displayName}: sync ${pe.reauthRequired ? "needs re-authentication" : "failed"}`,
        body: pe.message.slice(0, 300),
        url: "/accounts",
        dedupeKey: `connection-error:${conn.id}:${today}`,
        gate: "notifyConnectionErrors",
      }).catch((err) => console.error("[sync] could not send connection-error notification", loggableError(err)));
    }
    return { ...emptySummary(skipped ? "skipped" : "error", pe.message), logId: log.id, errorCode: pe.code };
  }
}

/**
 * Text for an unexpected (non-provider) failure, shown to the connection's owner only. A database error's
 * message is the whole failed query with its parameters (synced values included), so only the driver's
 * own cause ("value too long for type ...") is shown; the full error goes to the server log.
 */
function internalErrorMessage(err: unknown): string {
  const e = err instanceof Error ? err : null;
  const cause = e?.cause instanceof Error ? e.cause.message : null;
  if (cause || e?.message.startsWith("Failed query")) {
    return `Couldn't save the synced data${cause ? ` (${cause.slice(0, 200)})` : ""}. The server log has details.`;
  }
  return `Sync failed: ${(e?.message ?? "unknown error").split("\n")[0].slice(0, 200)}`;
}

/** When the provider says it last refreshed a balance; never in the future, else now. */
function balanceTime(asOf: string | null | undefined): Date {
  const t = asOf ? new Date(asOf) : null;
  return t && !Number.isNaN(t.getTime()) && t.getTime() <= Date.now() ? t : new Date();
}

function quotaUpdate(conn: ConnectionRow, today: string, used: number | undefined) {
  if (!used) return {};
  const base = conn.rateLimitDate === today ? conn.rateLimitCount : 0;
  return { rateLimitDate: today, rateLimitCount: base + used };
}

interface PersistStats {
  accounts: number;
  added: number;
  updated: number;
  removed: number;
  holdings: number;
  warnings: string[];
}

async function persistResult(tx: Tx, conn: ConnectionRow, result: SyncResult, today: string): Promise<PersistStats> {
  const stats: PersistStats = { accounts: 0, added: 0, updated: 0, removed: 0, holdings: 0, warnings: [] };

  // Merged account groups (finance/merge.ts) span connections: one household's syncs persist in turn.
  await lockAccountGroups(tx, conn.householdId);
  const [checkpoint] = await tx.select({ cursor: connections.syncCursor, success: connections.lastSuccessAt })
    .from(connections).where(eq(connections.id, conn.id)).for("update");
  if (!checkpoint || checkpoint.cursor !== conn.syncCursor ||
      checkpoint.success?.getTime() !== conn.lastSuccessAt?.getTime()) {
    throw new ProviderError("This connection was synced elsewhere. Refresh and retry.", "provider");
  }
  await setActor(tx, "sync");

  // ---- 1. Accounts ------------------------------------------------------------------------
  const existingAccounts = await tx.select().from(accounts).where(eq(accounts.connectionId, conn.id));
  const byExt = new Map<string, AccountRow>(existingAccounts.map((a) => [a.externalId, a]));
  const existingIds = existingAccounts.map((a) => a.id);
  // Accounts of this connection that other feeds are merged into, and the accounts its feeds are merged into.
  const hasSources = new Set(
    existingIds.length
      ? (await tx.selectDistinct({ id: accounts.mergedIntoId }).from(accounts).where(inArray(accounts.mergedIntoId, existingIds))).map((r) => r.id!)
      : [],
  );
  const primaryIds = [...new Set(existingAccounts.map((a) => a.mergedIntoId).filter((v): v is string => !!v))];
  const primaries = new Map<string, AccountRow>(
    primaryIds.length ? (await tx.select().from(accounts).where(inArray(accounts.id, primaryIds))).map((a) => [a.id, a]) : [],
  );
  const remember = (row: AccountRow) => {
    if (row.connectionId === conn.id) byExt.set(row.externalId, row);
    if (primaries.has(row.id)) primaries.set(row.id, row);
  };

  for (const na of result.accounts) {
    const ex = byExt.get(na.externalId);
    if (ex) {
      const sign = ex.invertSign ? -1 : 1;
      const asOf = balanceTime(na.balanceAsOf);
      // A merged group shows the most recent balance any of its feeds reported.
      const keepBalance = hasSources.has(ex.id) && !!ex.balanceUpdatedAt && asOf.getTime() < ex.balanceUpdatedAt.getTime();
      const reported = na.currentBalanceCents;
      const [upd] = await tx
        .update(accounts)
        .set({
          name: na.name,
          officialName: na.officialName ?? ex.officialName,
          mask: na.mask ?? ex.mask,
          institutionName: na.institutionName ?? ex.institutionName,
          subtype: na.subtype ?? ex.subtype,
          currency: currencyCode(na.currency, ex.currency),
          ...(keepBalance || reported === null
            ? {}
            : { currentBalanceCents: reported * sign, availableBalanceCents: na.availableBalanceCents ?? null, balanceUpdatedAt: asOf }),
          creditLimitCents: na.creditLimitCents ?? ex.creditLimitCents,
          // Merged in the database: card and loan details a person saves meanwhile stay.
          metadata: sql`${accounts.metadata} || ${JSON.stringify(na.metadata ?? {})}::jsonb`,
        })
        .where(eq(accounts.id, ex.id))
        .returning();
      remember(upd);
      const p = upd.mergedIntoId ? primaries.get(upd.mergedIntoId) : undefined;
      if (p && upd.balanceUpdatedAt && (!p.balanceUpdatedAt || upd.balanceUpdatedAt.getTime() > p.balanceUpdatedAt.getTime())) {
        const [pu] = await tx
          .update(accounts)
          .set({ currentBalanceCents: upd.currentBalanceCents, availableBalanceCents: upd.availableBalanceCents, balanceUpdatedAt: upd.balanceUpdatedAt })
          .where(eq(accounts.id, p.id))
          .returning();
        remember(pu);
        await upsertAccountSnapshot(tx, pu.id, today, pu.currentBalanceCents);
      }
    } else {
      const [ins] = await tx
        .insert(accounts)
        .values({
          householdId: conn.householdId,
          connectionId: conn.id,
          provider: conn.provider,
          externalId: na.externalId,
          createdByUserId: conn.userId,
          name: na.name,
          officialName: na.officialName ?? null,
          mask: na.mask ?? null,
          institutionName: na.institutionName ?? conn.institutionName,
          accountClass: na.accountClass,
          subtype: na.subtype ?? null,
          currency: currencyCode(na.currency),
          // None yet: nothing is recorded for its days either (`snapshotConnection`), until one comes.
          currentBalanceCents: na.currentBalanceCents ?? 0,
          availableBalanceCents: na.availableBalanceCents ?? null,
          creditLimitCents: na.creditLimitCents ?? null,
          balanceUpdatedAt: na.currentBalanceCents === null ? null : balanceTime(na.balanceAsOf),
          visibility: "personal", // private by default; the owner chooses to share
          metadata: na.metadata ?? {},
        })
        .returning();
      await tx.insert(accountMembers).values({ accountId: ins.id, userId: conn.userId, accessLevel: "owner" });
      byExt.set(na.externalId, ins);
    }
    stats.accounts++;
  }
  const feedAccounts = [...byExt.values()];
  const accountIds = feedAccounts.map((a) => a.id);
  /** Where a feed's transactions live: the account it is merged into, else itself. */
  const targetOf = (a: AccountRow) => a.mergedIntoId ?? a.id;
  // An account whose other feed's connection was removed still holds that one's rows.
  const hadSources = await withRemovedFeeds(tx, accountIds);
  const inGroup = (a: AccountRow) => !!a.mergedIntoId || hasSources.has(a.id) || hadSources.has(a.id);
  const keyOf = (accountId: string, ext: string) => `${accountId}|${ext}`;

  // ---- 2. Transactions ----------------------------------------------------------------------
  // Plaid lists a pending charge that posted under `removed` in the same sync that adds the posted one
  // (`pending_transaction_id`). Such a row goes only after the posted one has taken it over below
  // (category, notes, receipts); removing it first would leave nothing to carry.
  const { transactions: listed, removed: removedIds } = await settlePending(tx, feedAccounts, result, today);
  const replacedIds = new Set(listed.map((t) => t.replacesExternalId).filter((v): v is string => !!v));
  /** Rows of locked statements stay when a feed removes them; their history says so (once). */
  async function holdRemoval(where: ReturnType<typeof and>) {
    const locked = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(where, sql`${transactions.reconciliationId} is not null`));
    for (const r of locked) await logHeldChange(tx, r.id, "removed", null, true);
  }
  /**
   * Rows a feed took back (never a locked statement's). One another feed still reports becomes that feed's (`handOverShared`);
   * the rest go, and the other sides of their transfers are let go first.
   */
  async function deleteRows(where: ReturnType<typeof and>) {
    const back = await tx.select({ id: transactions.id }).from(transactions).where(and(where, isNull(transactions.reconciliationId))).orderBy(asc(transactions.id)).for("update");
    const gone = await handOverShared(tx, back.map((r) => r.id));
    stats.updated += back.length - gone.length;
    if (!gone.length) return;
    await releasePartners(tx, gone);
    await tx.delete(transactions).where(inArray(transactions.id, gone));
    stats.removed += gone.length;
  }
  async function removeRows(extIds: string[]) {
    if (!accountIds.length || !extIds.length) return;
    const sources = feedAccounts.filter((a) => a.mergedIntoId);
    // These feeds' links to them go first, all of them: a link that is left is another feed's, which still reports the row.
    for (const ids of chunk(extIds)) {
      await tx
        .delete(transactionAliases)
        .where(and(inArray(transactionAliases.accountId, accountIds), inArray(transactionAliases.externalId, ids)));
    }
    for (const ids of chunk(extIds)) {
      const listed = and(inArray(transactions.accountId, accountIds), inArray(transactions.externalId, ids));
      await holdRemoval(listed);
      await deleteRows(listed);
      if (!sources.length) continue;
      // Rows a merged feed created in its group go too; rows it only shared with another feed stay.
      for (const part of chunk(sources.flatMap((s) => ids.map((e) => mergedExternalId(s.id, e))))) {
        const where = and(inArray(transactions.accountId, [...new Set(sources.map(targetOf))]), inArray(transactions.externalId, part));
        await holdRemoval(where);
        await deleteRows(where);
      }
    }
  }

  // A transaction for an account the provider didn't list is left out and noted (the sync is "partial"):
  // failing the whole sync would stall the feed with nothing the person can do about it.
  const incoming = listed.filter((t) => {
    if (byExt.has(t.accountExternalId)) return true;
    stats.warnings.push(`Skipped transaction ${t.externalId}: unknown account ${t.accountExternalId}`);
    return false;
  });

  /**
   * What people gave a pending row goes to its posted one, when that was here already as a row of its own: the edits, "a transfer"
   * or "not one", receipts, an expected refund, a split (unless a person already split or categorized the posted row), and
   * every feed's link to it. The caller deletes the pending row.
   */
  async function giveToPosted(from: TxRow, to: TxRow) {
    await tx.update(transactions).set({ wasPending: true }).where(eq(transactions.id, to.id));
    if (from.userModifiedAt && !to.userModifiedAt) {
      await tx.update(transactions).set({
        payee: from.payee, notes: from.notes ?? to.notes, tags: [...new Set([...to.tags, ...from.tags])],
        householdSplit: from.householdSplit, isExcluded: from.isExcluded,
        userModifiedAt: from.userModifiedAt, userModifiedBy: from.userModifiedBy,
        ...(!to.isSplit && from.categoryId && from.categorizedBy === "user" ?
          { categoryId: from.categoryId, categorizedBy: "user" as const, needsReview: from.needsReview } : {}),
      }).where(and(eq(transactions.id, to.id), isNull(transactions.userModifiedAt)));
    }
    if (from.transferUserSet && !to.transferUserSet && !(from.isTransfer && to.isSplit && to.categorizedBy === "user")) {
      // A split a rule made on the posted row gives way, and so does an automatic pair when it is no transfer.
      if (from.isTransfer && to.isSplit) await replaceSplits(tx, to.id, to.amountCents, []);
      if (!from.isTransfer && to.transferPairId) await dissolvePairsOf(tx, [to.id]);
      await tx.update(transactions).set({ isTransfer: from.isTransfer, transferUserSet: true, needsReview: from.needsReview }).where(eq(transactions.id, to.id));
    }
    if (from.isSplit && !to.isSplit && to.categorizedBy !== "user") {
      // Never onto a transfer: what a person marked or linked on the posted row stays, an automatic one is let go.
      await carrySplitTo(tx, to.id, to.amountCents, (await loadSplitParts(tx, [from.id])).get(from.id) ?? [], from.categorizedBy);
    }
    await tx
      .update(transactionReceipts)
      .set({ transactionId: to.id })
      .where(
        and(
          eq(transactionReceipts.transactionId, from.id),
          sql`${transactionReceipts.sha256} not in (select sha256 from transaction_receipts where transaction_id = ${to.id}::uuid)`,
        ),
      );
    await moveRefunds(tx, from.id, to.id);
    await tx.update(transactionAliases).set({ transactionId: to.id }).where(eq(transactionAliases.transactionId, from.id));
  }

  /**
   * Two rows turn out to be one charge: the posted one stays, with what people gave the other and every feed's id for it. A locked
   * statement's stays whichever it is; false = both are.
   */
  async function joinRows(pending: TxRow, posted: TxRow): Promise<boolean> {
    const [from, to] = pending.reconciliationId ? [posted, pending] : [pending, posted];
    if (from.reconciliationId) return false;
    await giveToPosted(from, to);
    await keepAsLink(tx, from, to.id);
    await releasePartners(tx, [from.id]);
    await tx.delete(transactions).where(eq(transactions.id, from.id));
    return true;
  }

  /**
   * The rows feeds' transaction ids already became, keyed `feedAccountId|externalId`: an account's
   * own rows, else (merged groups) via `transaction_aliases`. `owned` = it is this feed's row, which
   * it may rewrite; another feed's becomes its own only when it posts what that one calls pending.
   */
  async function findRows(extIds: string[]) {
    const out = new Map<string, { row: TxRow; owned: boolean; reported: FeedReport | null }>();
    const direct = feedAccounts.filter((a) => !a.mergedIntoId).map((a) => a.id);
    for (const ids of chunk([...new Set(extIds)])) {
      if (direct.length) {
        const rows = await tx
          .select()
          .from(transactions)
          .where(and(inArray(transactions.accountId, direct), inArray(transactions.externalId, ids)));
        for (const r of rows) out.set(keyOf(r.accountId, r.externalId), { row: r, owned: true, reported: null });
      }
      // Aliases outlive a group (a feed that was unmerged, or kept after the group's other connection
      // was removed), so they are always consulted; fuzzy matching below is for current groups only.
      const linked = await tx
        .select({ accountId: transactionAliases.accountId, externalId: transactionAliases.externalId, reported: transactionAliases.reported, row: transactions })
        .from(transactionAliases)
        .innerJoin(transactions, eq(transactions.id, transactionAliases.transactionId))
        .where(and(inArray(transactionAliases.accountId, accountIds), inArray(transactionAliases.externalId, ids)));
      for (const l of linked) {
        const k = keyOf(l.accountId, l.externalId);
        if (!out.has(k)) out.set(k, { row: l.row, owned: l.row.externalId === mergedExternalId(l.accountId, l.externalId), reported: l.reported });
      }
    }
    return out;
  }

  const signed = (acct: AccountRow, cents: number) => (acct.invertSign ? -cents : cents);
  const statusOf = (nt: NormalizedTransaction) => (nt.pending ? ("pending" as const) : ("posted" as const));
  /** What the feed says of its own row is no longer what the row says. */
  const saysOtherwise = (ex: TxRow, nt: NormalizedTransaction, acct: AccountRow) =>
    ex.amountCents !== signed(acct, nt.amountCents) ||
    ex.currency !== currencyCode(nt.currency, acct.currency) ||
    ex.date !== nt.date ||
    (ex.status !== "reconciled" && ex.status !== statusOf(nt)) ||
    ex.rawDescription !== nt.description;

  // Every row this sync rewrites or takes back is locked first, all at once and in id order like the people's own changes: one
  // saved a moment ago is in what is read below, and one that comes while this runs waits and then finds the row as it became.
  {
    const leaving = new Set([...removedIds, ...replacedIds]);
    const feedOf = new Map(feedAccounts.map((a) => [a.id, a]));
    const said = new Map(incoming.map((t) => [keyOf(byExt.get(t.accountExternalId)!.id, t.externalId), t]));
    const touched = [...(await findRows([...leaving, ...incoming.map((t) => t.externalId)]))].filter(([k, { row, owned }]) => {
      const [feedId, ext] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
      const nt = said.get(k);
      return leaving.has(ext) || (!!nt && (owned ? saysOtherwise(row, nt, feedOf.get(feedId)!) : row.status === "pending" && !nt.pending));
    });
    await lockTransactionRows(tx, conn.householdId, touched.flatMap(([, { row }]) => [row.id, row.transferPairId]));
  }
  await removeRows(removedIds.filter((id) => !replacedIds.has(id)));

  if (incoming.length) {
    const existing = await findRows(incoming.map((t) => t.externalId));
    // A feed's late "pending" about a row another feed has as posted as well changes nothing: it has posted.
    const unposting = incoming.flatMap((nt) => {
      const found = existing.get(keyOf(byExt.get(nt.accountExternalId)!.id, nt.externalId));
      return nt.pending && found?.owned && found.row.status !== "pending" ? [found.row.id] : [];
    });
    const postedElsewhere = await sharedRows(tx, unposting);
    /** `said`: the feed's own words, for a row that is another feed's. */
    async function link(acct: AccountRow, ext: string, transactionId: string, said: NormalizedTransaction | null) {
      const reported = said ? reportFor(acct, said) : null;
      await tx
        .insert(transactionAliases)
        .values({ accountId: acct.id, externalId: ext, transactionId, householdId: conn.householdId, reported })
        .onConflictDoUpdate({ target: [transactionAliases.accountId, transactionAliases.externalId], set: { transactionId, reported } });
    }
    const reportFor = (acct: AccountRow, nt: NormalizedTransaction) => reportOf(nt, signed(acct, nt.amountCents), currencyCode(nt.currency, acct.currency));
    /** A locked row keeps its amount and date: what the feed reports otherwise is noted in its history, once. */
    async function holdReported(row: TxRow, amountCents: number, date: string) {
      if (row.amountCents !== amountCents) await logHeldChange(tx, row.id, "amount", row.amountCents, amountCents);
      if (row.date !== date) await logHeldChange(tx, row.id, "date", row.date, date);
    }
    /**
     * A new id replacing a locked row: the row takes it (its amount and date stay), so later syncs and removals find
     * it and it is never added twice. A row another feed created is only linked to it.
     */
    async function holdReplacement(acct: AccountRow, nt: NormalizedTransaction, row: TxRow) {
      const own = (ext: string) => (targetOf(acct) === acct.id ? ext : mergedExternalId(acct.id, ext));
      if (nt.replacesExternalId && row.externalId === own(nt.replacesExternalId)) {
        await tx.update(transactions).set({ externalId: own(nt.externalId) }).where(eq(transactions.id, row.id));
      }
      if (acct.mergedIntoId || row.externalId !== own(nt.replacesExternalId ?? "")) {
        if (nt.replacesExternalId) {
          await tx.delete(transactionAliases).where(and(eq(transactionAliases.accountId, acct.id), eq(transactionAliases.externalId, nt.replacesExternalId)));
        }
        await link(acct, nt.externalId, row.id, nt);
      }
      await holdReported(row, signed(acct, nt.amountCents), nt.date);
    }

    /**
     * A new amount, currency or a return to pending means a row's pair may no longer be one: it is unlinked (a person's choice
     * of "transfer" stays). A bank only moving the date keeps a person's link; an automatic one is matched again by
     * detectTransfers below.
     */
    const noLongerFits = (row: TxRow, nt: NormalizedTransaction, acct: AccountRow) =>
      row.amountCents !== signed(acct, nt.amountCents) || currencyCode(nt.currency, acct.currency) !== row.currency || nt.pending ||
      (row.date !== nt.date && !row.transferUserSet);

    /**
     * Another feed already has this charge as a posted row of its own, because a tip or its day kept that one from being matched with
     * the pending row here: at exactly the amount this feed posts, from the day the charge was made to three days after it posted.
     */
    async function postedAlready(acct: AccountRow, nt: NormalizedTransaction, pending: TxRow): Promise<TxRow | null> {
      if (nt.pending || pending.status !== "pending" || !inGroup(acct)) return null;
      const said = reportFor(acct, nt);
      const made = [pending.date, pending.authorizedDate, nt.authorizedDate].filter((v): v is string => !!v).sort()[0];
      const rows = (await rowsOfOtherFeeds(tx, acct, made, addDays(nt.date, MERGE_MATCH_WINDOW_DAYS))).filter((r) => r.status !== "pending" && r.amountCents === said.amountCents);
      if (!rows.length) return null;
      const together = await namesSeenTogether(tx, acct.id, targetOf(acct), [said.merchantKey], rows.flatMap((r) => r.merchantKey || []));
      const id = matchTransactions([said], rows.map(asCandidate), together).matches.get(0);
      return id ? ((await lockTransactionRows(tx, conn.householdId, [id]))[0] ?? null) : null;
    }
    /** A pending row's charge is posted as `nt`, and `posted` is another feed's row of it: that one stays, and this feed's id goes to it. */
    async function joinPosted(acct: AccountRow, nt: NormalizedTransaction, pending: TxRow, posted: TxRow) {
      await joinRows(pending, posted);
      if (nt.replacesExternalId) await unlink(acct, nt.replacesExternalId);
      await link(acct, nt.externalId, posted.id, nt);
      stats.updated++;
    }
    const unlink = (acct: AccountRow, ext: string) =>
      tx.delete(transactionAliases).where(and(eq(transactionAliases.accountId, acct.id), eq(transactionAliases.externalId, ext)));

    const newOnes: NormalizedTransaction[] = [];
    /** Charges this feed has posted, whose row is another feed's that still calls them pending. */
    const posting: { acct: AccountRow; nt: NormalizedTransaction }[] = [];
    for (const nt of incoming) {
      const acct = byExt.get(nt.accountExternalId)!;
      const amountCents = signed(acct, nt.amountCents);
      const status = statusOf(nt);
      const found = existing.get(keyOf(acct.id, nt.externalId));
      if (!found) {
        newOnes.push(nt);
        continue;
      }
      const ex = found.row;
      if (!found.owned) {
        if (ex.status === "pending" && !nt.pending) posting.push({ acct, nt });
        else if (!sameReport(found.reported, reportFor(acct, nt))) await link(acct, nt.externalId, ex.id, nt);
        continue;
      }
      if (ex.reconciliationId) {
        await holdReported(ex, amountCents, nt.date);
        if (ex.rawDescription !== nt.description) {
          await tx.update(transactions).set({ rawDescription: nt.description, rawPayload: nt.raw }).where(eq(transactions.id, ex.id));
        }
        continue;
      }
      if (nt.pending && postedElsewhere.has(ex.id)) continue;
      if (saysOtherwise(ex, nt, acct)) {
        const posted = await postedAlready(acct, nt, ex);
        if (posted) {
          await joinPosted(acct, nt, ex, posted);
          continue;
        }
        if (ex.transferPairId && noLongerFits(ex, nt, acct)) await dissolvePairsOf(tx, [ex.id]);
        await tx
          .update(transactions)
          .set({
            amountCents,
            date: nt.date,
            authorizedDate: nt.authorizedDate ?? ex.authorizedDate,
            status: ex.status === "reconciled" ? "reconciled" : status,
            wasPending: ex.wasPending || (ex.status === "pending" && !nt.pending),
            rawDescription: nt.description,
            currency: currencyCode(nt.currency, acct.currency),
            providerCategory: nt.providerCategory ?? ex.providerCategory,
            rawPayload: nt.raw,
          })
          .where(eq(transactions.id, ex.id));
        // A split follows its charge's new amount (a tip added when it posts).
        if (ex.isSplit && ex.amountCents !== amountCents) {
          await applySplitParts(tx, ex.id, amountCents, (await loadSplitParts(tx, [ex.id])).get(ex.id) ?? []);
        }
        stats.updated++;
      }
    }

    const merchantKeys = Array.from(new Set([...newOnes, ...posting.map((p) => p.nt)].map((t) => normalizeMerchant(t.description, t.merchantName).key)));
    const catCtx = await loadCategorizationContext(tx, conn.householdId, merchantKeys);
    const ruleHits = new Map<string, number>();

    /**
     * A new row's values, or what a pending row (`carry`) becomes. A rule's split (`planned`, by row key) applies unless the
     * pending row already has a category or a split, or is a transfer; the caller inserts its parts after the row. A split
     * that comes along stays one, whatever a rule says of transfers.
     */
    function buildInsert(
      nt: NormalizedTransaction,
      acct: AccountRow,
      carry: TxRow | undefined,
      planned: Map<string, { amountCents: number; parts: PlannedPart[] }>,
    ): typeof transactions.$inferInsert {
      const target = targetOf(acct);
      const amountCents = signed(acct, nt.amountCents);
      const status = statusOf(nt);
      const cat = categorize(catCtx, {
        accountId: target,
        amountCents,
        description: nt.description,
        merchantName: nt.merchantName,
      });
      for (const id of cat.matchedRuleIds) ruleHits.set(id, (ruleHits.get(id) ?? 0) + 1);
      const externalId = target === acct.id ? nt.externalId : mergedExternalId(acct.id, nt.externalId);
      const isTransfer = carry?.isSplit ? false : carry?.transferUserSet || carry?.transferPairId ? carry.isTransfer : cat.isTransfer;
      const ruleSplit = cat.split && !carry?.isSplit && !carry?.categoryId && !isTransfer ? cat.split : null;
      if (ruleSplit) planned.set(keyOf(target, externalId), { amountCents, parts: ruleSplit });
      return {
        householdId: conn.householdId,
        accountId: target,
        externalId,
        date: nt.date,
        authorizedDate: nt.authorizedDate ?? null,
        amountCents,
        currency: currencyCode(nt.currency, acct.currency),
        rawDescription: nt.description,
        payee: carry?.userModifiedAt ? carry.payee : cat.payee,
        merchantKey: cat.merchantKey,
        categoryId: carry?.isSplit ? null : (carry?.categoryId ?? cat.categoryId),
        notes: carry?.notes ?? null,
        tags: carry?.tags?.length ? carry.tags : cat.tags,
        status,
        isTransfer,
        transferUserSet: carry?.transferUserSet ?? false,
        isExcluded: carry?.isExcluded ?? cat.isExcluded,
        needsReview: carry ? carry.needsReview : cat.needsReview,
        householdSplit: carry?.householdSplit ?? null,
        isSplit: !!carry?.isSplit || !!ruleSplit,
        categorizedBy: carry?.categoryId || carry?.isSplit ? carry.categorizedBy : cat.categorizedBy,
        providerCategory: nt.providerCategory ?? null,
        userModifiedAt: carry?.userModifiedAt ?? null,
        userModifiedBy: carry?.userModifiedBy ?? null,
        rawPayload: nt.raw,
      };
    }

    /** Insert new rows; a merged feed links each to its id. */
    async function insertAll(items: { nt: NormalizedTransaction; acct: AccountRow }[]) {
      const sourceOf = new Map<string, { acct: AccountRow; ext: string }>();
      const planned = new Map<string, { amountCents: number; parts: PlannedPart[] }>();
      const rows = items.map(({ nt, acct }) => {
        const row = buildInsert(nt, acct, undefined, planned);
        if (acct.mergedIntoId) sourceOf.set(keyOf(row.accountId, row.externalId), { acct, ext: nt.externalId });
        return row;
      });
      const ruleSplits: { transactionId: string; amountCents: number; parts: PlannedPart[] }[] = [];
      for (const part of chunk(rows, 250)) {
        const ins = await tx
          .insert(transactions)
          .values(part)
          .onConflictDoNothing()
          .returning({ id: transactions.id, accountId: transactions.accountId, externalId: transactions.externalId });
        stats.added += ins.length;
        for (const r of ins) {
          const s = sourceOf.get(keyOf(r.accountId, r.externalId));
          if (s) await link(s.acct, s.ext, r.id, null);
          const plan = planned.get(keyOf(r.accountId, r.externalId));
          if (plan) ruleSplits.push({ transactionId: r.id, ...plan });
        }
      }
      await insertPlannedSplits(tx, ruleSplits);
    }

    /**
     * A pending charge posted under a new id: its row becomes the posted one. The same row, so what hangs on it stays: the
     * category, notes and split people gave it right after paying, receipts, an expected refund, its history, and what the
     * group's other feeds said of it. It counts as new now (`created_at`), for the alerts and the AI's look at new rows.
     */
    async function takeOver(acct: AccountRow, nt: NormalizedTransaction, pending: TxRow) {
      let row = pending;
      const amountCents = signed(acct, nt.amountCents);
      if (row.transferPairId && noLongerFits(row, nt, acct)) {
        await dissolvePairsOf(tx, [row.id]);
        [row] = await lockTransactionRows(tx, conn.householdId, [row.id]);
      }
      const planned = new Map<string, { amountCents: number; parts: PlannedPart[] }>();
      const values = buildInsert(nt, acct, row, planned);
      const [there] = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.accountId, row.accountId), eq(transactions.externalId, values.externalId)));
      // A kept account's own rows need no link to be found.
      for (const ext of [nt.externalId, nt.replacesExternalId]) if (ext) await unlink(acct, ext);
      if (acct.mergedIntoId) await link(acct, nt.externalId, there?.id ?? row.id, null);
      // Here already without this feed's link to it: that one takes what the pending row had.
      if (there) {
        await giveToPosted(row, there);
        await releasePartners(tx, [row.id]);
        await tx.delete(transactions).where(eq(transactions.id, row.id));
        return;
      }
      await tx
        .update(transactions)
        .set({
          ...values,
          accountId: row.accountId,
          authorizedDate: nt.authorizedDate ?? row.authorizedDate,
          providerCategory: nt.providerCategory ?? row.providerCategory,
          status: row.status === "reconciled" ? "reconciled" : values.status,
          wasPending: row.wasPending || (row.status === "pending" && !nt.pending),
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(transactions.id, row.id));
      if (row.isSplit && row.amountCents !== amountCents) {
        await applySplitParts(tx, row.id, amountCents, (await loadSplitParts(tx, [row.id])).get(row.id) ?? []);
      }
      for (const plan of planned.values()) await insertPlannedSplits(tx, [{ transactionId: row.id, ...plan }]);
      stats.added++;
    }

    /**
     * This feed has a charge posted whose row is another feed's that still calls it pending: the row is this one's from now on, and
     * the other keeps a link saying so, by which its own posted transaction finds the row later (or its removal ends the link).
     */
    async function postForOther(acct: AccountRow, nt: NormalizedTransaction, row: TxRow) {
      const posted = await postedAlready(acct, nt, row);
      if (posted) return joinPosted(acct, nt, row, posted);
      await keepAsLink(tx, row);
      await takeOver(acct, nt, row);
      stats.added--;
      stats.updated++;
    }
    for (const { acct, nt } of posting) {
      const now = (await findRows([nt.externalId])).get(keyOf(acct.id, nt.externalId));
      if (now && !now.owned && now.row.status === "pending") await postForOther(acct, nt, now.row);
      else if (now) await link(acct, nt.externalId, now.row.id, nt);
    }

    // Read now: the rows above may have been rewritten since. One new id takes a pending row over; a second one is a charge of its own.
    const taken = new Set<string>();
    const pendingOf = async (acct: AccountRow, nt: NormalizedTransaction) => {
      const key = keyOf(acct.id, nt.replacesExternalId ?? "");
      if (!nt.replacesExternalId || taken.has(key)) return undefined;
      const prev = (await findRows([nt.replacesExternalId])).get(key);
      if (prev) taken.add(key);
      return prev;
    };

    const lone: { nt: NormalizedTransaction; acct: AccountRow }[] = [];
    const byGroupedAccount = new Map<string, NormalizedTransaction[]>();
    for (const nt of newOnes) {
      const acct = byExt.get(nt.accountExternalId)!;
      if (!inGroup(acct)) {
        const pending = (await pendingOf(acct, nt))?.row;
        if (!pending) {
          lone.push({ nt, acct });
          continue;
        }
        if (pending.reconciliationId) await holdReplacement(acct, nt, pending);
        else await takeOver(acct, nt, pending);
      } else {
        const list = byGroupedAccount.get(acct.id) ?? [];
        list.push(nt);
        byGroupedAccount.set(acct.id, list);
      }
    }
    await insertAll(lone);

    // Merged groups, one feed at a time (kept accounts first) so a transaction that two feeds of this
    // connection both report is matched against the row the first one just added.
    const groupedFeeds = feedAccounts.filter((a) => byGroupedAccount.has(a.id)).sort((a, b) => Number(!!a.mergedIntoId) - Number(!!b.mergedIntoId));
    for (const acct of groupedFeeds) {
      const target = targetOf(acct);
      const toInsert: { nt: NormalizedTransaction; acct: AccountRow }[] = [];
      const toMatch: NormalizedTransaction[] = [];
      for (const nt of byGroupedAccount.get(acct.id)!) {
        const prev = await pendingOf(acct, nt);
        if (!prev) toMatch.push(nt);
        else if (prev.owned && prev.row.reconciliationId) await holdReplacement(acct, nt, prev.row);
        else if (prev.owned) {
          const posted = await postedAlready(acct, nt, prev.row);
          if (posted) await joinPosted(acct, nt, prev.row, posted);
          else await takeOver(acct, nt, prev.row);
        } else if (prev.row.status === "pending" && !nt.pending) await postForOther(acct, nt, prev.row);
        else {
          // The row is another feed's: this one's new id follows its old one there, unless that feed posted another amount. Then
          // the two were different charges that looked alike while pending.
          await unlink(acct, nt.replacesExternalId!);
          if (prev.row.status === "pending" || prev.row.amountCents === signed(acct, nt.amountCents)) await link(acct, nt.externalId, prev.row.id, nt);
          else toMatch.push(nt);
        }
      }

      if (toMatch.length) {
        const days = toMatch.flatMap((t) => [t.date, t.authorizedDate].filter((v): v is string => !!v)).sort();
        const candidates = await rowsOfOtherFeeds(tx, acct, addDays(days[0], -(MERGE_MATCH_WINDOW_DAYS + 10)), addDays(days[days.length - 1], MERGE_MATCH_WINDOW_DAYS + 10));
        const said = toMatch.map((nt) => reportFor(acct, nt));
        const together = await namesSeenTogether(tx, acct.id, target, said.map((r) => r.merchantKey), candidates.flatMap((c) => c.merchantKey || []));
        const { matches } = matchTransactions(said, candidates.map(asCandidate), together);
        const posts = new Set(candidates.filter((r) => r.status === "pending").map((r) => r.id));
        const locked = new Map((await lockTransactionRows(tx, conn.householdId, toMatch.flatMap((nt, i) => (!nt.pending && posts.has(matches.get(i) ?? "") ? matches.get(i) : null)))).map((r) => [r.id, r]));
        for (const [i, nt] of toMatch.entries()) {
          const id = matches.get(i);
          const pending = id ? locked.get(id) : undefined;
          if (!id) toInsert.push({ nt, acct });
          else if (pending) await postForOther(acct, nt, pending);
          else await link(acct, nt.externalId, id, nt);
        }
      }
      await insertAll(toInsert);
    }
    for (const [ruleId, count] of ruleHits) {
      await tx
        .update(rules)
        .set({ matchCount: sql`${rules.matchCount} + ${count}`, lastMatchedAt: new Date() })
        .where(eq(rules.id, ruleId));
    }
  }

  // Pending rows whose posted row was already here (so nothing carried them): their receipts (and a
  // split, unless a person already split or categorized the posted row) move to it, then they go.
  const removeLater = removedIds.filter((id) => replacedIds.has(id));
  if (accountIds.length && removeLater.length) {
    const later = new Set(removeLater);
    const pairs = incoming.filter((t) => t.replacesExternalId && later.has(t.replacesExternalId));
    for (const t of pairs) {
      const acct = byExt.get(t.accountExternalId)!;
      const rows = await findRows([t.replacesExternalId!, t.externalId]);
      const from = rows.get(keyOf(acct.id, t.replacesExternalId!));
      const to = rows.get(keyOf(acct.id, t.externalId));
      if (!from || !to || from.row.id === to.row.id) continue;
      if (from.owned) await giveToPosted(from.row, to.row);
      // Another feed's row: one charge, unless that feed has posted it with another amount (then only this feed's link to it ends).
      else if (from.row.status === "pending" || from.row.amountCents === to.row.amountCents) await joinRows(from.row, to.row);
    }
    await removeRows(removeLater);
  }

  // ---- 3. Holdings --------------------------------------------------------------------------
  const authoritative = new Set(result.holdingsAuthoritativeFor ?? []);
  for (const h of result.holdings) authoritative.add(h.accountExternalId);
  for (const ext of authoritative) {
    const acct = byExt.get(ext);
    if (!acct) continue;
    const list = combineHoldings(result.holdings.filter((h) => h.accountExternalId === ext), acct.currency);
    for (const h of list) {
      await tx
        .insert(holdings)
        .values({
          accountId: acct.id,
          securityKey: h.securityKey,
          ticker: h.ticker ?? null,
          name: h.name ?? null,
          securityType: h.securityType,
          quantity: h.quantity,
          price: h.price,
          marketValueCents: h.marketValueCents,
          costBasisCents: h.costBasisCents ?? null,
          currency: currencyCode(h.currency, acct.currency),
          priceAsOf: h.priceAsOf ? new Date(h.priceAsOf) : new Date(),
          externalId: h.externalId ?? null,
          rawPayload: h.raw,
        })
        .onConflictDoUpdate({
          target: [holdings.accountId, holdings.securityKey],
          set: {
            ticker: h.ticker ?? null,
            name: h.name ?? null,
            securityType: h.securityType,
            quantity: h.quantity,
            price: h.price,
            marketValueCents: h.marketValueCents,
            costBasisCents: h.costBasisCents ?? null,
            currency: currencyCode(h.currency, acct.currency),
            priceAsOf: h.priceAsOf ? new Date(h.priceAsOf) : new Date(),
            rawPayload: h.raw,
            updatedAt: new Date(),
          },
        });
      stats.holdings++;
    }
    const keys = list.map((h) => h.securityKey);
    await tx
      .delete(holdings)
      .where(
        and(
          eq(holdings.accountId, acct.id),
          eq(holdings.isManual, false),
          keys.length ? notInArray(holdings.securityKey, keys) : sql`true`,
        ),
      );
  }

  // ---- 4. Today's snapshots -----------------------------------------------------------------
  await snapshotConnection(tx, conn.id, today);
  return stats;
}

/** How long after a scheduled sync fails to reach its provider (timeout, reset) it is tried again. */
export const SCHEDULED_RETRY_DELAY_MS = 5 * 60_000;

/** A failed scheduled sync worth one more try: the provider was unreachable, nothing was wrong with it. */
export const willRetry = (s: SyncSummary) => s.status === "error" && s.errorCode === "network";

/**
 * Scheduled sync of every connection that is due (`scheduledSyncDue`; sequential; SimpleFIN quota respected by adapter),
 * or only of the given ones. A deactivated person's goes on only while one of its accounts is shared: nobody can see the rest.
 * Connections whose provider was unreachable are retried once, in the background, after
 * SCHEDULED_RETRY_DELAY_MS; only a failed retry notifies.
 */
export async function runScheduledSyncs(only?: string[]): Promise<SyncSummary[]> {
  const rows = await db
    .select({
      id: connections.id,
      settings: connections.settings,
      status: connections.status,
      lastSyncedAt: connections.lastSyncedAt,
      lastSuccessAt: connections.lastSuccessAt,
    })
    .from(connections)
    .where(
      and(
        notInArray(connections.provider, ["manual"]),
        only ? inArray(connections.id, only) : undefined,
        sql`(exists (select 1 from users u where u.id = ${connections.userId} and u.is_active)
          or exists (select 1 from accounts a left join accounts k on k.id = a.merged_into_id
            where a.connection_id = ${connections.id} and coalesce(k.visibility, a.visibility) = 'shared'))`,
      ),
    );
  const now = new Date();
  const out: SyncSummary[] = [];
  const retry: string[] = [];
  for (const row of rows) {
    if (!scheduledSyncDue({ ...row, scheduledSyncEnabled: (row.settings as ConnectionSettings)?.scheduledSyncEnabled }, now)) continue;
    const summary = await runConnectionSync(row.id, { trigger: "scheduled", quietNetworkError: true });
    if (willRetry(summary)) retry.push(row.id);
    out.push(summary);
  }
  if (retry.length) {
    setTimeout(() => {
      void (async () => {
        for (const id of retry) {
          const summary = await runConnectionSync(id, { trigger: "scheduled" });
          console.log(`[sync] retry of ${id}: ${summary.status}${summary.status === "error" ? ` (${summary.message})` : ""}`);
        }
      })().catch((err) => console.error("[sync] scheduled retry failed", loggableError(err)));
    }, SCHEDULED_RETRY_DELAY_MS).unref();
  }
  return out;
}
