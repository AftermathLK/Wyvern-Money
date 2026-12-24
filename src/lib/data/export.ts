import "server-only";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import {
  accountBalanceSnapshots,
  budgetAllocations,
  expectedRefunds,
  holdings,
  households,
  merchantMemory,
  reconciliations,
  recurringSeries,
  rules,
  transactionChanges,
  transactionReceipts,
  transactionSplits,
  transactions,
  users,
} from "@/lib/db/schema";
import { collectionsForExport } from "./collections";
import { emailForExport } from "./email";
import { bonusesForExport } from "./bonuses";
import { getContributionSettings } from "./contributions";
import { goalsForExport } from "./goals";
import { getPaperlessLinkView, paystubsForExport } from "./paystubs";
import { countsInCashFlow } from "@/lib/finance/cash-flow";
import { isCollectionAccount } from "@/lib/finance/collections";
import { UNCATEGORIZED_KEY } from "@/lib/finance/reports";
import { getCategoryIndex } from "./reports";
import { retirementPlansForExport } from "./retirement";
import { getPasskeys } from "./settings";
import { listOwnAiTokens } from "@/lib/mcp/auth";
import { listSavedReports } from "./saved-reports";
import { targetMixesForExport } from "./target-mix";
import { seriesScopeFilter } from "./recurring";
import { ruleAsSeen, visibleRulesWhere } from "./rules";

/**
 * "Export my data": a readable JSON copy of everything the caller can see in the app — their own
 * accounts and the shared ones, with transactions, balances, holdings, budgets, goals, rules and memory.
 * Built only from DAL-filtered reads: other members' personal accounts never appear, and their
 * personal categories stay masked exactly as in the UI. Money is in integer cents (minor units);
 * quantities and prices are exact decimal strings.
 */
export async function buildPersonalExport(auth: AuthContext) {
  const [household, accounts, categoryIndex] = await Promise.all([
    db.query.households.findFirst({ where: eq(households.id, auth.user.householdId), columns: { name: true, baseCurrency: true, timezone: true } }),
    listAccessibleAccounts(auth, "all", { includeArchived: true }),
    getCategoryIndex(auth),
  ]);
  const ids = accounts.map((a) => a.id);
  const label = (id: string | null) => (id ? (categoryIndex.get(id)?.label ?? null) : null);
  const group = (id: string | null) => (id ? (categoryIndex.get(id)?.groupName ?? null) : null);
  const mineCategoryIds = [...categoryIndex.values()].filter((c) => c.mine).map((c) => c.id);

  const none = Promise.resolve([]);
  const [txRows, splitRows, balanceRows, holdingRows, budgetRows, ruleRows, memoryRows, seriesRows] = await Promise.all([
    ids.length
      ? db
          .select({
            id: transactions.id,
            accountId: transactions.accountId,
            date: transactions.date,
            authorizedDate: transactions.authorizedDate,
            amountCents: transactions.amountCents,
            currency: transactions.currency,
            description: transactions.rawDescription,
            payee: transactions.payee,
            categoryId: transactions.categoryId,
            notes: transactions.notes,
            tags: transactions.tags,
            status: transactions.status,
            isTransfer: transactions.isTransfer,
            isExcluded: transactions.isExcluded,
            needsReview: transactions.needsReview,
            isSplit: transactions.isSplit,
            householdSplit: transactions.householdSplit,
            categorizedBy: transactions.categorizedBy,
            reconciliationId: transactions.reconciliationId,
          })
          .from(transactions)
          .where(inArray(transactions.accountId, ids))
          .orderBy(asc(transactions.date), asc(transactions.id))
      : none,
    ids.length
      ? db
          .select({
            transactionId: transactionSplits.transactionId,
            categoryId: transactionSplits.categoryId,
            amountCents: transactionSplits.amountCents,
            memo: transactionSplits.memo,
            householdSplit: transactionSplits.householdSplit,
          })
          .from(transactionSplits)
          .innerJoin(transactions, eq(transactions.id, transactionSplits.transactionId))
          .where(inArray(transactions.accountId, ids))
          .orderBy(asc(transactionSplits.sortOrder))
      : none,
    ids.length
      ? db
          .select({ accountId: accountBalanceSnapshots.accountId, date: accountBalanceSnapshots.snapshotDate, balanceCents: accountBalanceSnapshots.balanceCents, source: accountBalanceSnapshots.source })
          .from(accountBalanceSnapshots)
          .where(inArray(accountBalanceSnapshots.accountId, ids))
          .orderBy(asc(accountBalanceSnapshots.accountId), asc(accountBalanceSnapshots.snapshotDate))
      : none,
    ids.length
      ? db
          .select({
            accountId: holdings.accountId,
            ticker: holdings.ticker,
            name: holdings.name,
            securityType: holdings.securityType,
            quantity: holdings.quantity,
            price: holdings.price,
            marketValueCents: holdings.marketValueCents,
            costBasisCents: holdings.costBasisCents,
            expenseRatioPpm: holdings.expenseRatioPpm,
            currency: holdings.currency,
            priceAsOf: holdings.priceAsOf,
            isManual: holdings.isManual,
          })
          .from(holdings)
          .where(inArray(holdings.accountId, ids))
      : none,
    mineCategoryIds.length
      ? db
          .select({ categoryId: budgetAllocations.categoryId, month: budgetAllocations.month, budgetedCents: budgetAllocations.budgetedCents, notes: budgetAllocations.notes })
          .from(budgetAllocations)
          .where(and(eq(budgetAllocations.householdId, auth.user.householdId), inArray(budgetAllocations.categoryId, mineCategoryIds)))
          .orderBy(asc(budgetAllocations.month))
      : none,
    db
      .select({
        name: rules.name,
        scope: rules.scope,
        createdByUserId: rules.createdByUserId,
        writtenByUserId: rules.writtenByUserId,
        isEnabled: rules.isEnabled,
        conditions: rules.conditions,
        actions: rules.actions,
        stopProcessing: rules.stopProcessing,
      })
      .from(rules)
      .where(visibleRulesWhere(auth))
      .orderBy(asc(rules.priority)),
    db
      .select({
        merchantKey: merchantMemory.merchantKey,
        cleanPayee: merchantMemory.cleanPayee,
        categoryId: merchantMemory.categoryId,
        isConfirmed: merchantMemory.isConfirmed,
        ownerUserId: merchantMemory.ownerUserId,
      })
      .from(merchantMemory)
      .where(and(eq(merchantMemory.householdId, auth.user.householdId), or(isNull(merchantMemory.ownerUserId), eq(merchantMemory.ownerUserId, auth.user.id))))
      .orderBy(asc(merchantMemory.merchantKey)),
    db.select().from(recurringSeries).where(seriesScopeFilter(auth, "all")),
  ]);

  const accountIds = new Set(ids);
  const [goalRows, bonusRows, retirementRows, paystubRows, contributions, paperless, email, reports, targetMixes, myPasskeys, aiTokens] = await Promise.all([
    goalsForExport(auth, accountIds, label),
    bonusesForExport(auth),
    retirementPlansForExport(auth, accountIds),
    paystubsForExport(auth),
    getContributionSettings(auth),
    getPaperlessLinkView(auth),
    emailForExport(auth),
    listSavedReports(auth),
    targetMixesForExport(auth),
    getPasskeys(auth),
    listOwnAiTokens(auth),
  ]);
  const collectionRows = await collectionsForExport(new Set(accounts.filter(isCollectionAccount).map((a) => a.id)), new Set(txRows.map((t) => t.id)), auth.user.id);
  const receiptRows = ids.length
    ? await db
        .select({
          transactionId: transactionReceipts.transactionId,
          fileName: transactionReceipts.fileName,
          contentType: transactionReceipts.contentType,
          sizeBytes: transactionReceipts.sizeBytes,
          addedAt: transactionReceipts.createdAt,
        })
        .from(transactionReceipts)
        .innerJoin(transactions, eq(transactions.id, transactionReceipts.transactionId))
        .where(inArray(transactions.accountId, ids))
        .orderBy(asc(transactionReceipts.createdAt))
    : [];
  // Expected refunds of these accounts' charges (their deposits are on the same account).
  const refundRows = ids.length
    ? await db
        .select({
          transactionId: expectedRefunds.transactionId,
          amountCents: expectedRefunds.amountCents,
          expectedBy: expectedRefunds.expectedBy,
          note: expectedRefunds.note,
          status: expectedRefunds.status,
          settledBy: expectedRefunds.receivedTransactionId,
          receivedCents: expectedRefunds.receivedCents,
          receivedOn: expectedRefunds.receivedOn,
        })
        .from(expectedRefunds)
        .innerJoin(transactions, eq(transactions.id, expectedRefunds.transactionId))
        .where(inArray(transactions.accountId, ids))
    : [];
  const refundByTx = new Map(refundRows.map(({ transactionId, ...r }) => [transactionId, r]));
  // Locked statements of these accounts, and each transaction's change history (names as the person may see them).
  const statementRows = ids.length
    ? await db
        .select({
          id: reconciliations.id,
          accountId: reconciliations.accountId,
          periodStart: reconciliations.periodStart,
          closingDate: reconciliations.closingDate,
          openingBalanceCents: reconciliations.openingBalanceCents,
          closingBalanceCents: reconciliations.closingBalanceCents,
          fromPdfStatement: sql<boolean>`${reconciliations.importBatchId} is not null`,
          lockedAt: reconciliations.createdAt,
        })
        .from(reconciliations)
        .where(inArray(reconciliations.accountId, ids))
        .orderBy(asc(reconciliations.accountId), asc(reconciliations.closingDate))
    : [];
  const closingOf = new Map(statementRows.map((r) => [r.id, r.closingDate]));
  const changeRows = ids.length
    ? await db
        .select({
          transactionId: transactionChanges.transactionId,
          at: transactionChanges.changedAt,
          actor: transactionChanges.actor,
          by: users.displayName,
          field: transactionChanges.field,
          from: transactionChanges.oldValue,
          to: transactionChanges.newValue,
          notApplied: transactionChanges.held,
        })
        .from(transactionChanges)
        .innerJoin(transactions, eq(transactions.id, transactionChanges.transactionId))
        .leftJoin(users, and(eq(users.id, transactionChanges.userId), eq(users.householdId, transactionChanges.householdId)))
        .where(inArray(transactions.accountId, ids))
        .orderBy(asc(transactionChanges.changedAt), asc(transactionChanges.id))
    : [];
  /** A category as the person may name it; an account only when it's in this export. */
  const historyValue = (field: string, v: unknown): unknown => {
    if (field === "category") return typeof v === "string" ? label(v) : null;
    if (field === "account") return typeof v === "string" && accountIds.has(v) ? v : v === null ? null : "another account";
    if (field === "parts" && Array.isArray(v)) {
      return v.map((p: { categoryId?: unknown; cents?: unknown }) => ({ category: typeof p.categoryId === "string" ? label(p.categoryId) : null, amountCents: p.cents }));
    }
    return v;
  };
  const historyByTx = new Map<string, unknown[]>();
  for (const { transactionId, field, from, to, ...c } of changeRows) {
    historyByTx.set(transactionId, [...(historyByTx.get(transactionId) ?? []), { ...c, field, from: historyValue(field, from), to: historyValue(field, to) }]);
  }
  const receiptsByTx = new Map<string, Omit<(typeof receiptRows)[number], "transactionId">[]>();
  for (const { transactionId, ...r } of receiptRows) receiptsByTx.set(transactionId, [...(receiptsByTx.get(transactionId) ?? []), r]);
  const splitsByTx = new Map<string, typeof splitRows>();
  for (const s of splitRows) splitsByTx.set(s.transactionId, [...(splitsByTx.get(s.transactionId) ?? []), s]);

  return {
    format: "wyvern-money-personal-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    notes: [
      "Everything you can see in Wyvern Money: your accounts and the household's shared accounts. Other members' personal accounts are not included.",
      "Money is in integer cents (minor units) of the account's currency. Negative transaction amounts leave the account; liabilities have negative balances.",
      "Receipts are listed by name; the files themselves are on each transaction in the app.",
    ],
    user: { name: auth.user.displayName, email: auth.user.email, role: auth.user.role },
    household: household ? { name: household.name, baseCurrency: household.baseCurrency, timezone: household.timezone } : null,
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.customName || a.name,
      institution: a.institutionName,
      mask: a.mask,
      class: a.accountClass,
      subtype: a.subtype,
      currency: a.currency,
      provider: a.provider,
      visibility: a.visibility,
      yourAccess: a.accessLevel,
      isArchived: a.isArchived,
      includeInNetWorth: a.includeInNetWorth,
      countsInCashFlow: countsInCashFlow(a),
      currentBalanceCents: a.currentBalanceCents,
      availableBalanceCents: a.availableBalanceCents,
      creditLimitCents: a.creditLimitCents,
      balanceUpdatedAt: a.balanceUpdatedAt,
    })),
    statements: statementRows,
    transactions: txRows.map(({ categoryId, reconciliationId, ...t }) => ({
      ...t,
      lockedInStatementClosing: reconciliationId ? (closingOf.get(reconciliationId) ?? null) : null,
      history: historyByTx.get(t.id),
      category: label(categoryId),
      categoryGroup: group(categoryId),
      splits: t.isSplit
        ? (splitsByTx.get(t.id) ?? []).map((s) => ({ category: label(s.categoryId), amountCents: s.amountCents, memo: s.memo, householdSplit: s.householdSplit }))
        : undefined,
      receipts: receiptsByTx.get(t.id),
      expectedRefund: refundByTx.get(t.id),
    })),
    balanceHistory: balanceRows,
    holdings: holdingRows,
    // Items of the collections in this export; a linked purchase or sale only when that transaction is in it too.
    collectionItems: collectionRows,
    categories: [...categoryIndex.values()]
      .filter((c) => c.mine)
      .map((c) => ({ group: c.groupName, name: c.name, scope: c.scope, budgetMode: c.budgetMode, isHidden: c.isHidden })),
    budgets: budgetRows.map(({ categoryId, ...b }) => ({ ...b, category: label(categoryId) })),
    recurring: seriesRows
      .filter((s) => !s.accountId || accountIds.has(s.accountId))
      .map((s) => ({
        name: s.name,
        payee: s.payee,
        scope: s.scope,
        accountId: s.accountId,
        category: label(s.categoryId),
        amountCents: s.amountCents,
        frequency: s.frequency,
        nextDueDate: s.nextDueDate,
        lastSeenDate: s.lastSeenDate,
        isActive: s.isActive,
        isSubscription: s.isSubscription,
        notes: s.notes,
      })),
    goals: goalRows,
    plannedBonuses: bonusRows,
    // This person's retirement plans; accounts only those in this export.
    retirementPlans: retirementRows,
    // The family's target mix and this person's own (shares in basis points by asset class).
    targetMixes,
    // The household's saved reports and this person's own; accounts only those in this export, categories by name.
    savedReports: reports.map(({ name, scope, target, definition: d }) => ({
      name,
      scope,
      target,
      view: d.view,
      period: d.period,
      groupBy: d.groupBy,
      accounts: { mode: d.accounts.mode, values: d.accounts.values.filter((id) => accountIds.has(id)) },
      categories: { mode: d.categories.mode, values: d.categories.values.map((id) => (id === UNCATEGORIZED_KEY ? "Uncategorized" : label(id))).filter(Boolean) },
      merchants: d.merchants,
      tags: d.tags,
    })),
    paystubs: paystubRows,
    contributionSettings: contributions,
    // Names, addresses and dates; the keys themselves stay on the devices.
    passkeys: myPasskeys.map((p) => ({ name: p.name, address: p.rpId, synced: p.backedUp, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt })),
    // Names and dates; a token itself is shown once when it's made and never stored.
    aiAccessTokens: aiTokens.map((t) => ({ name: t.name, includesPersonalAccounts: t.includePersonal, createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt })),
    paperlessLink: paperless ? { baseUrl: paperless.baseUrl, tagName: paperless.tagName, lastCheckedAt: paperless.lastCheckedAt } : null,
    // A card's account only when it's one of the accounts in this export.
    emailAlerts: {
      link: email.link,
      cards: email.cards.map((c) => ({ ...c, accountId: c.accountId && accountIds.has(c.accountId) ? c.accountId : null })),
    },
    // As the Rules page shows them, in order (`ruleAsSeen`: never another member's private account). How often a rule matched counts
    // other members' rows too, so it isn't listed.
    rules: ruleRows.flatMap((r) => {
      const seen = ruleAsSeen(auth, r, accountIds);
      if (!seen) return [];
      const { name, scope, isEnabled, conditions, actions, stopProcessing, elsewhere } = seen;
      return [{ name, scope, isEnabled, conditions, actions, stopProcessing, ...(elsewhere ? { alsoLimitedToAccountsYouCannotSee: true } : {}) }];
    }),
    merchantMemory: memoryRows.map(({ categoryId, ownerUserId, ...m }) => ({ ...m, scope: ownerUserId ? "personal" : "family", category: label(categoryId) })),
  };
}
