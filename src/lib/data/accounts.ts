import "server-only";
import { and, count, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext, ACCESS_RANK } from "@/lib/auth/access";
import { addDays, todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { countsInCashFlow } from "@/lib/finance/cash-flow";
import { DEBT_CLASSES, debtOf, type DebtInfo } from "@/lib/finance/debt";
import { entryMovesBalance } from "@/lib/finance/manual-entries";
import {
  accountMembers,
  accounts,
  connections,
  syncLogs,
  transactions,
  users,
  type AccessLevel,
  type AccountClass,
  type ProviderId,
} from "@/lib/db/schema";
import type { ConnectionSettings } from "@/lib/db/schema/types";
import { findDuplicateGroups } from "@/lib/finance/duplicates";
import { propertyOf, type PropertyInfo, type ValuationUsage } from "@/lib/property/info";
import { valuationUsage } from "@/lib/property/valuation";
import { PROVIDER_META } from "@/lib/providers/meta";
import { getProviderStatuses, type ProviderStatus } from "@/lib/providers/config";
import { isSyncRunning } from "@/lib/providers/sync-engine";
import { logForOthers, type SyncLogView } from "@/lib/providers/sync-view";
import type { Scope } from "@/lib/scope";
import { isCollectionAccount } from "@/lib/finance/collections";

export interface AccountMemberView {
  userId: string;
  displayName: string;
  accessLevel: AccessLevel;
}

/** Another feed of the same real account, merged into it (shown to the owner only). */
export interface MergedSourceView {
  id: string;
  name: string;
  providerName: string;
  connectionName: string;
  institutionName: string | null;
  currency: string;
  currentBalanceCents: number;
  balanceUpdatedAt: Date | null;
}

export interface AccountView {
  id: string;
  connectionId: string;
  provider: ProviderId;
  name: string;
  providerName: string;
  officialName: string | null;
  institutionName: string | null;
  mask: string | null;
  accountClass: AccountClass;
  subtype: string | null;
  currency: string;
  currentBalanceCents: number;
  availableBalanceCents: number | null;
  creditLimitCents: number | null;
  balanceUpdatedAt: Date | null;
  invertSign: boolean;
  visibility: "personal" | "shared";
  isArchived: boolean;
  /** Left out of lists and pickers; still counts in net worth. */
  isHidden: boolean;
  includeInNetWorth: boolean;
  /** In another currency than the household's: in none of its totals, whatever the two switches say. */
  foreign: boolean;
  /** Counts in income, spending and budgets (`finance/cash-flow.ts`). */
  countsInCashFlow: boolean;
  accessLevel: AccessLevel;
  /** A transaction entered by hand moves this account's balance (a manual cash or card account). */
  entriesMoveBalance: boolean;
  mergedSources: MergedSourceView[];
  ownerUserId: string;
  ownerName: string;
  /** Only populated for accounts the caller owns or that are shared. */
  members: AccountMemberView[];
  /** Manual real-estate accounts: address and last estimate, plus the household's RentCast setup. */
  property: { info: PropertyInfo | null; valuation: ValuationUsage } | null;
  /** Cards and loans: the rate and payment entered for payoff plans (null for other accounts). */
  debt: DebtInfo | null;
  /** A collection (Investments → Collections): its balance is its items', never typed. */
  isCollection: boolean;
}

export interface ConnectionView {
  id: string;
  provider: ProviderId;
  displayName: string;
  institutionName: string | null;
  environment: string | null;
  status: "active" | "error" | "reauth_required" | "disabled";
  /** The last sync that worked (a failed try changes nothing here). */
  lastSuccessAt: Date | null;
  /** Why it isn't syncing: the provider's own words for the owner, a fixed line for anyone else. */
  lastError: string | null;
  /** Requests used today against the provider quota (SimpleFIN). */
  requestsToday: number;
  settings: ConnectionSettings;
  ownerUserId: string;
  ownerName: string;
  accessLevel: AccessLevel;
  accountCount: number;
  isRunning: boolean;
  logs: SyncLogView[];
}

export interface AccountsPageData {
  accounts: AccountView[];
  connections: ConnectionView[];
  providers: Record<ProviderId, ProviderStatus>;
  /** Live Plaid links the viewer may know of (`knownPlaidLinks`), not the household's total. */
  plaidProductionItems: number;
  /** Accounts of mine that look like the same real account (see finance/merge.ts). */
  duplicateGroups: string[][];
  /** My synced accounts at 0 with no transactions in 90 days: offered to hide. */
  emptyAccountIds: string[];
}

/**
 * The Plaid links a person may know of: their own, and those behind an account they can see. Another member's wholly personal
 * link is never counted or named, though it takes one of the plan's places too.
 */
export async function knownPlaidLinks(auth: AuthContext) {
  const visible = await listAccessibleAccounts(auth, "all", { includeArchived: true });
  const ids = [...new Set(visible.filter((a) => a.provider === "plaid").map((a) => a.connectionId))];
  return db
    .select({ userId: connections.userId, institutionId: connections.institutionId, environment: connections.environment })
    .from(connections)
    .where(
      and(
        eq(connections.householdId, auth.user.householdId),
        eq(connections.provider, "plaid"),
        ids.length ? or(eq(connections.userId, auth.user.id), inArray(connections.id, ids)) : eq(connections.userId, auth.user.id),
      ),
    );
}

/** The scope's accounts that no total counts, being in another currency than the household's. */
export async function getOtherCurrencyAccounts(auth: AuthContext, scope: Scope, only?: readonly AccountClass[]) {
  return (await listAccessibleAccounts(auth, scope))
    .filter((a) => a.foreign && (!only || only.includes(a.accountClass)))
    .map((a) => ({ id: a.id, name: a.customName || a.name, currency: a.currency, balanceCents: a.currentBalanceCents }));
}

export async function getAccountsPageData(auth: AuthContext, scope: Scope, timezone: string): Promise<AccountsPageData> {
  const visible = await listAccessibleAccounts(auth, scope, { includeArchived: true });
  const accountIds = visible.map((a) => a.id);
  const me = auth.user.id;
  const visibleIds = new Set(accountIds);
  // Merged feeds of accounts I own and can see here (they never show on their own).
  const sources = (await listAccessibleAccounts(auth, "all", { includeArchived: true, includeMerged: true })).filter(
    (a) => a.mergedIntoId && a.accessLevel === "owner" && visibleIds.has(a.mergedIntoId),
  );

  // Members (household-internal names only) for visible accounts.
  const memberRows = accountIds.length
    ? await db
        .select({
          accountId: accountMembers.accountId,
          userId: accountMembers.userId,
          accessLevel: accountMembers.accessLevel,
          displayName: users.displayName,
        })
        .from(accountMembers)
        .innerJoin(users, eq(users.id, accountMembers.userId))
        .where(inArray(accountMembers.accountId, accountIds))
    : [];
  const membersByAccount = new Map<string, AccountMemberView[]>();
  const ownerByAccount = new Map<string, { userId: string; displayName: string }>();
  for (const m of memberRows) {
    if (m.accessLevel === "owner") ownerByAccount.set(m.accountId, { userId: m.userId, displayName: m.displayName });
    const list = membersByAccount.get(m.accountId) ?? [];
    list.push({ userId: m.userId, displayName: m.displayName, accessLevel: m.accessLevel });
    membersByAccount.set(m.accountId, list);
  }

  // Connections: those behind visible accounts, plus my own connections that have no accounts yet.
  const connIdsFromAccounts = [...new Set([...visible, ...sources].map((a) => a.connectionId))];
  const connRows = await db
    .select({
      id: connections.id,
      provider: connections.provider,
      displayName: connections.displayName,
      institutionName: connections.institutionName,
      environment: connections.environment,
      status: connections.status,
      lastSuccessAt: connections.lastSuccessAt,
      lastError: connections.lastError,
      rateLimitDate: connections.rateLimitDate,
      rateLimitCount: connections.rateLimitCount,
      settings: connections.settings,
      userId: connections.userId,
      ownerName: users.displayName,
    })
    .from(connections)
    .innerJoin(users, eq(users.id, connections.userId))
    .where(
      and(
        eq(connections.householdId, auth.user.householdId),
        connIdsFromAccounts.length
          ? or(inArray(connections.id, connIdsFromAccounts), eq(connections.userId, me))
          : eq(connections.userId, me),
      ),
    )
    .orderBy(connections.createdAt);

  const allConnIds = connRows.map((c) => c.id);
  const accountCounts = allConnIds.length
    ? await db
        .select({ connectionId: accounts.connectionId, n: count() })
        .from(accounts)
        .where(inArray(accounts.connectionId, allConnIds))
        .groupBy(accounts.connectionId)
    : [];
  const countByConn = new Map(accountCounts.map((r) => [r.connectionId, r.n]));

  const keptConns = connRows.filter(
    (c) => connIdsFromAccounts.includes(c.id) || (c.userId === me && !countByConn.get(c.id) && scope !== "family"),
  );
  const keptIds = keptConns.map((c) => c.id);

  // Last 5 sync logs per connection.
  const logRows = keptIds.length
    ? await db.execute<{
        id: string;
        connection_id: string;
        trigger: string;
        status: string;
        started_at: string;
        duration_ms: number | null;
        transactions_added: number;
        transactions_updated: number;
        transactions_removed: number;
        warnings: string[];
        error: string | null;
      }>(sql`
        select * from (
          select l.*, row_number() over (partition by l.connection_id order by l.started_at desc) as rn
          from ${syncLogs} l
          where l.connection_id in (${sql.join(keptIds.map((id) => sql`${id}::uuid`), sql`, `)})
        ) x where rn <= 5 order by started_at desc
      `)
    : [];
  const logsByConn = new Map<string, SyncLogView[]>();
  for (const l of logRows) {
    const list = logsByConn.get(l.connection_id) ?? [];
    list.push({
      id: l.id,
      trigger: l.trigger,
      status: l.status,
      startedAt: new Date(l.started_at),
      durationMs: l.duration_ms,
      counts: { added: l.transactions_added, updated: l.transactions_updated, removed: l.transactions_removed },
      warnings: l.warnings ?? [],
      error: l.error,
    });
    logsByConn.set(l.connection_id, list);
  }

  // Best access level + visible-account count per connection, derived from the visible accounts.
  const bestAccess = new Map<string, AccessLevel>();
  const visibleCountByConn = new Map<string, number>();
  for (const a of visible) {
    const cur = bestAccess.get(a.connectionId);
    if (!cur || ACCESS_RANK[a.accessLevel] > ACCESS_RANK[cur]) bestAccess.set(a.connectionId, a.accessLevel);
    visibleCountByConn.set(a.connectionId, (visibleCountByConn.get(a.connectionId) ?? 0) + 1);
  }

  const logsFor = (connId: string, ownerId: string, ownerName: string): SyncLogView[] => {
    const logs = logsByConn.get(connId) ?? [];
    return ownerId === me ? logs : logs.map((l) => logForOthers(l, ownerName));
  };

  const today = todayISO(timezone);
  const connectionViews: ConnectionView[] = keptConns.map((c) => ({
    id: c.id,
    provider: c.provider,
    displayName: c.displayName,
    institutionName: c.institutionName,
    environment: c.environment,
    status: c.status,
    lastSuccessAt: c.lastSuccessAt,
    lastError: c.userId === me || !c.lastError ? c.lastError : `It isn't syncing right now; ${c.ownerName} can see why.`,
    requestsToday: c.rateLimitDate === today ? c.rateLimitCount : 0,
    settings: c.userId === me ? (c.settings ?? {}) : {},
    ownerUserId: c.userId,
    ownerName: c.ownerName,
    accessLevel: c.userId === me ? "owner" : (bestAccess.get(c.id) ?? "viewer"),
    accountCount: c.userId === me ? (countByConn.get(c.id) ?? 0) : (visibleCountByConn.get(c.id) ?? 0),
    isRunning: isSyncRunning(c.id),
    logs: logsFor(c.id, c.userId, c.ownerName),
  }));

  const connName = new Map(connRows.map((c) => [c.id, c.displayName]));
  const sourcesOf = new Map<string, MergedSourceView[]>();
  for (const s of sources) {
    const list = sourcesOf.get(s.mergedIntoId!) ?? [];
    list.push({
      id: s.id,
      name: s.customName || s.name,
      providerName: PROVIDER_META[s.provider].name,
      connectionName: connName.get(s.connectionId) ?? PROVIDER_META[s.provider].name,
      institutionName: s.institutionName,
      currency: s.currency,
      currentBalanceCents: s.currentBalanceCents,
      balanceUpdatedAt: s.balanceUpdatedAt,
    });
    sourcesOf.set(s.mergedIntoId!, list);
  }

  const valuation = visible.some((a) => a.provider === "manual" && a.accountClass === "real_estate")
    ? await valuationUsage(db, auth.user.householdId, todayISO(timezone).slice(0, 7))
    : null;

  const accountViews: AccountView[] = visible.map((a) => {
    const owner = ownerByAccount.get(a.id);
    const isOwner = a.accessLevel === "owner";
    const members = membersByAccount.get(a.id) ?? [];
    return {
      id: a.id,
      connectionId: a.connectionId,
      provider: a.provider,
      name: a.customName || a.name,
      providerName: a.name,
      officialName: a.officialName,
      institutionName: a.institutionName,
      mask: a.mask,
      accountClass: a.accountClass,
      subtype: a.subtype,
      currency: a.currency,
      currentBalanceCents: a.currentBalanceCents,
      availableBalanceCents: a.availableBalanceCents,
      creditLimitCents: a.creditLimitCents,
      balanceUpdatedAt: a.balanceUpdatedAt,
      invertSign: a.invertSign,
      visibility: a.visibility,
      isArchived: a.isArchived,
      isHidden: a.isHidden,
      includeInNetWorth: a.includeInNetWorth,
      foreign: a.foreign,
      countsInCashFlow: countsInCashFlow(a),
      accessLevel: a.accessLevel,
      entriesMoveBalance: entryMovesBalance(a),
      mergedSources: isOwner ? (sourcesOf.get(a.id) ?? []) : [],
      ownerUserId: owner?.userId ?? a.createdByUserId,
      ownerName: owner?.displayName ?? "",
      // Personal accounts: members are only meaningful (and only shown) to the owner.
      members: isOwner || a.visibility === "shared" ? members : [],
      property: valuation && a.provider === "manual" && a.accountClass === "real_estate" ? { info: propertyOf(a.metadata), valuation } : null,
      debt: DEBT_CLASSES.has(a.accountClass) ? debtOf(a.metadata) : null,
      isCollection: isCollectionAccount(a),
    };
  });

  const [providers, plaidLinks] = await Promise.all([getProviderStatuses(auth.user.householdId), knownPlaidLinks(auth)]);

  // Merge and hide suggestions cover my own synced, unarchived accounts only.
  const mine = visible.filter((a) => a.accessLevel === "owner" && a.provider !== "manual" && !a.isArchived);
  const duplicateGroups = findDuplicateGroups(
    mine.map((a) => ({
      id: a.id,
      connectionId: a.connectionId,
      name: a.name,
      mask: a.mask,
      institutionName: a.institutionName,
      accountClass: a.accountClass,
      currency: a.currency,
      currentBalanceCents: a.currentBalanceCents,
      balanceUpdatedAt: a.balanceUpdatedAt,
      notDuplicateOf: Array.isArray(a.metadata?.notDuplicateOf) ? (a.metadata.notDuplicateOf as string[]) : [],
    })),
  );
  const zero = mine.filter((a) => !a.isHidden && a.currentBalanceCents === 0 && !sourcesOf.has(a.id));
  const active = zero.length
    ? await db
        .selectDistinct({ id: transactions.accountId })
        .from(transactions)
        .where(and(inArray(transactions.accountId, zero.map((a) => a.id)), gte(transactions.date, addDays(today, -90))))
    : [];
  const activeIds = new Set(active.map((r) => r.id));
  const emptyAccountIds = zero.filter((a) => !activeIds.has(a.id)).map((a) => a.id);

  return {
    accounts: accountViews,
    connections: connectionViews,
    providers,
    plaidProductionItems: plaidLinks.filter((c) => c.environment === "production").length,
    duplicateGroups,
    emptyAccountIds,
  };
}

/** Recent sync history for a single connection (caller must have checked access). */
export async function getRecentSyncLogs(connectionId: string, limit = 20) {
  return db.select().from(syncLogs).where(eq(syncLogs.connectionId, connectionId)).orderBy(desc(syncLogs.startedAt)).limit(limit);
}
