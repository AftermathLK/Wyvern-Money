// Cron-safe (no `server-only`): background notification jobs reuse these reads with a system AuthContext.
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { monthEnd, monthStart, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import {
  categories,
  categoryGroups,
  transactions,
  transactionReceipts,
  transactionSplits,
  users,
  type AccessLevel,
  type AccountClass,
} from "@/lib/db/schema";
import type { SplitShares } from "@/lib/db/schema/types";
import { isEmailAlertRow } from "@/lib/email/plan";
import { countsInCashFlow } from "@/lib/finance/cash-flow";
import { entryMovesBalance, isManualEntry } from "@/lib/finance/manual-entries";
import type { Scope } from "@/lib/scope";
import { refundMarks, type RefundMark } from "./refunds";

export interface CategoryOption {
  id: string;
  name: string;
  groupName: string;
  groupKind: "income" | "fixed" | "variable" | "savings";
  scope: "family" | "personal";
  icon: string | null;
  color: string | null;
}

export interface TxSplitView {
  id: string;
  categoryId: string | null;
  amountCents: number;
  memo: string | null;
}

export interface TxView {
  id: string;
  date: string;
  accountId: string;
  amountCents: number;
  currency: string;
  payee: string;
  rawDescription: string;
  categoryId: string | null;
  notes: string | null;
  tags: string[];
  status: "pending" | "posted" | "reconciled";
  isTransfer: boolean;
  /** A person set the transfer flag (auto-matching leaves it alone); quick review's undo puts it back. */
  transferUserSet: boolean;
  hasTransferPair: boolean;
  /** The other side of a linked transfer, when the caller can see its account. */
  transferPartner: { id: string; accountId: string; accountName: string; date: string } | null;
  isExcluded: boolean;
  needsReview: boolean;
  isSplit: boolean;
  householdSplit: SplitShares | null;
  categorizedBy: string;
  /** Entered by hand (`manual:` id): the only rows whose amount, date and account can be changed, or deleted. */
  isManual: boolean;
  /** Recorded from a bank alert email (`email:` id): it can be deleted until a statement confirms it. */
  isEmailAlert: boolean;
  splits: TxSplitView[];
  /** Photos and PDFs attached to it (whoever sees the transaction sees them). */
  receipts: TxReceiptView[];
  /** An expected refund's charge, or the deposit that settled one. */
  refund: RefundMark | null;
  /** The closing date of the locked statement it's in: its amount, date and account stay as they are. */
  lockedThrough: string | null;
  /** Raised by every change (`transactions.version`): edit dialogs send it back, so a change made meanwhile is refused. */
  version: number;
}

export interface TxReceiptView {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface TxAccountView {
  id: string;
  name: string;
  accountClass: AccountClass;
  visibility: "personal" | "shared";
  accessLevel: AccessLevel;
  provider: string;
  currency: string;
  /** A transaction entered by hand moves this account's balance (a manual cash or card account). */
  entriesMoveBalance: boolean;
  /** Hidden accounts stay out of the account filter (their transactions still show). */
  isHidden: boolean;
  /** Counts in income, spending and budgets; rows of one that doesn't show only on request (or when its account is picked). */
  countsInCashFlow: boolean;
}

export interface TransactionsPageData {
  transactions: TxView[];
  accounts: TxAccountView[];
  /** Categories the caller may assign (family + own personal), sorted by group. */
  categoryOptions: CategoryOption[];
  /** Display label for every category id referenced on screen (others' personal ones masked). */
  categoryLabels: Record<string, string>;
  /** True when results were capped. */
  truncated: boolean;
  mode: "month" | "search" | "review";
}

const SEARCH_LIMIT = 500;
/** Quick review loads at most this many waiting transactions (it loads the next ones as these clear). */
export const REVIEW_LIMIT = 500;
const MONTH_LIMIT = 5000;

/**
 * Transactions visible to the caller in the current scope. Without `q`, the selected month;
 * with `q`, a cross-month search (most recent first, capped); with `review`, every one that needs
 * review, in any month (quick review); with `ids`, just those rows (quick review reading back a row it settled).
 */
export async function getTransactionsPageData(
  auth: AuthContext,
  scope: Scope,
  opts: { month: ISOMonth; q?: string | null; review?: boolean; ids?: string[] },
): Promise<TransactionsPageData> {
  const accessible = await listAccessibleAccounts(auth, scope);
  const accountViews: TxAccountView[] = accessible.map((a) => ({
    id: a.id,
    name: a.customName || a.name,
    accountClass: a.accountClass,
    visibility: a.visibility,
    accessLevel: a.accessLevel,
    provider: a.provider,
    currency: a.currency,
    entriesMoveBalance: entryMovesBalance(a),
    isHidden: a.isHidden,
    countsInCashFlow: countsInCashFlow(a),
  }));

  const catalog = await getCategoryCatalog(auth);
  const { categoryOptions, categoryLabels } = catalog;
  if (!accessible.length) {
    return { transactions: [], accounts: accountViews, categoryOptions, categoryLabels, truncated: false, mode: opts.review ? "review" : "month" };
  }

  const ids = accessible.map((a) => a.id);
  // Quick review works through what can be budgeted: accounts left out of cash flow wait on Transactions.
  const reviewIds = accessible.filter(countsInCashFlow).map((a) => a.id);
  const q = opts.review ? null : opts.q?.trim().slice(0, 100) || null;
  const mode: TransactionsPageData["mode"] = opts.review ? "review" : q ? "search" : "month";
  if (opts.review && !reviewIds.length) {
    return { transactions: [], accounts: accountViews, categoryOptions, categoryLabels, truncated: false, mode: "review" };
  }
  const where = opts.ids
    ? and(inArray(transactions.accountId, ids), inArray(transactions.id, opts.ids.length ? opts.ids : ["00000000-0000-0000-0000-000000000000"]))
    : opts.review
    ? and(inArray(transactions.accountId, reviewIds), eq(transactions.needsReview, true), eq(transactions.isExcluded, false))
    : q
    ? and(
        inArray(transactions.accountId, ids),
        or(
          ilike(transactions.payee, `%${escapeLike(q)}%`),
          ilike(transactions.rawDescription, `%${escapeLike(q)}%`),
          ilike(transactions.notes, `%${escapeLike(q)}%`),
        ),
      )
    : and(
        inArray(transactions.accountId, ids),
        gte(transactions.date, monthStart(opts.month)),
        lte(transactions.date, monthEnd(opts.month)),
      );
  const limit = mode === "review" ? REVIEW_LIMIT : q ? SEARCH_LIMIT : MONTH_LIMIT;

  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      accountId: transactions.accountId,
      amountCents: transactions.amountCents,
      currency: transactions.currency,
      payee: transactions.payee,
      rawDescription: transactions.rawDescription,
      categoryId: transactions.categoryId,
      notes: transactions.notes,
      tags: transactions.tags,
      status: transactions.status,
      isTransfer: transactions.isTransfer,
      transferUserSet: transactions.transferUserSet,
      transferPairId: transactions.transferPairId,
      isExcluded: transactions.isExcluded,
      needsReview: transactions.needsReview,
      isSplit: transactions.isSplit,
      householdSplit: transactions.householdSplit,
      categorizedBy: transactions.categorizedBy,
      externalId: transactions.externalId,
      lockedThrough: sql<string | null>`(select r.closing_date::text from reconciliations r where r.id = ${transactions.reconciliationId})`,
      version: transactions.version,
    })
    .from(transactions)
    .where(where)
    // One sync's rows share their created_at: the id keeps them in place when one of them is edited.
    .orderBy(desc(transactions.date), desc(transactions.createdAt), asc(transactions.id))
    .limit(limit + 1);

  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;

  const splitParentIds = page.filter((r) => r.isSplit).map((r) => r.id);
  const splitRows = splitParentIds.length
    ? await db
        .select({
          id: transactionSplits.id,
          transactionId: transactionSplits.transactionId,
          categoryId: transactionSplits.categoryId,
          amountCents: transactionSplits.amountCents,
          memo: transactionSplits.memo,
        })
        .from(transactionSplits)
        .where(inArray(transactionSplits.transactionId, splitParentIds))
        .orderBy(asc(transactionSplits.sortOrder))
    : [];
  const splitsByTx = new Map<string, TxSplitView[]>();
  for (const s of splitRows) {
    const list = splitsByTx.get(s.transactionId) ?? [];
    list.push({ id: s.id, categoryId: s.categoryId, amountCents: s.amountCents, memo: s.memo });
    splitsByTx.set(s.transactionId, list);
  }

  const receiptRows = page.length
    ? await db
        .select({
          id: transactionReceipts.id,
          transactionId: transactionReceipts.transactionId,
          fileName: transactionReceipts.fileName,
          contentType: transactionReceipts.contentType,
          sizeBytes: transactionReceipts.sizeBytes,
          createdAt: transactionReceipts.createdAt,
        })
        .from(transactionReceipts)
        .where(inArray(transactionReceipts.transactionId, page.map((r) => r.id)))
        .orderBy(asc(transactionReceipts.createdAt))
    : [];
  const receiptsByTx = new Map<string, TxReceiptView[]>();
  for (const { transactionId, createdAt, ...r } of receiptRows) {
    receiptsByTx.set(transactionId, [...(receiptsByTx.get(transactionId) ?? []), { ...r, createdAt: createdAt.toISOString() }]);
  }

  // The other side of each transfer pair, named only when the caller can see its account (in any
  // scope: a personal account of mine stays nameable while the family scope is selected).
  const partnerIds = [...new Set(page.map((r) => r.transferPairId).filter((id): id is string => !!id))];
  const partners = new Map<string, { id: string; accountId: string; accountName: string; date: string }>();
  if (partnerIds.length) {
    const visible = new Map(
      (await listAccessibleAccounts(auth, "all", { includeArchived: true })).map((a) => [a.id, a.customName || a.name]),
    );
    const rows = await db
      .select({ id: transactions.id, accountId: transactions.accountId, date: transactions.date })
      .from(transactions)
      .where(and(inArray(transactions.id, partnerIds), inArray(transactions.accountId, [...visible.keys()])));
    for (const p of rows) partners.set(p.id, { ...p, accountName: visible.get(p.accountId)! });
  }

  const refunds = await refundMarks(page.map((r) => r.id));

  const txs: TxView[] = page.map(({ transferPairId, externalId, ...r }) => ({
    ...r,
    isManual: isManualEntry(externalId),
    isEmailAlert: isEmailAlertRow(externalId),
    hasTransferPair: !!transferPairId,
    transferPartner: transferPairId ? (partners.get(transferPairId) ?? null) : null,
    splits: splitsByTx.get(r.id) ?? [],
    receipts: receiptsByTx.get(r.id) ?? [],
    refund: refunds.get(r.id) ?? null,
  }));

  return { transactions: txs, accounts: accountViews, categoryOptions, categoryLabels: labelsFor(catalog, txs), truncated, mode };
}

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * Category catalog for the caller: family categories + the caller's personal ones are assignable;
 * other members' personal categories are never named — only "<Name>'s personal".
 */
export async function getCategoryCatalog(auth: AuthContext) {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      scope: categories.scope,
      ownerUserId: categories.ownerUserId,
      isHidden: categories.isHidden,
      icon: categories.icon,
      color: categories.color,
      groupName: categoryGroups.name,
      groupKind: categoryGroups.kind,
      groupSort: categoryGroups.sortOrder,
      sort: categories.sortOrder,
      ownerName: users.displayName,
    })
    .from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .leftJoin(users, eq(users.id, categories.ownerUserId))
    .where(eq(categories.householdId, auth.user.householdId))
    .orderBy(asc(categoryGroups.sortOrder), asc(categories.sortOrder), asc(categories.name));

  const categoryOptions: CategoryOption[] = [];
  const categoryLabels: Record<string, string> = {};
  const othersLabels: Record<string, string> = {};
  for (const c of rows) {
    const mine = c.scope === "family" || c.ownerUserId === auth.user.id;
    if (!mine) {
      othersLabels[c.id] = `${c.ownerName ?? "Someone"}'s personal`;
      continue;
    }
    categoryLabels[c.id] = c.name;
    if (c.isHidden) continue;
    categoryOptions.push({
      id: c.id,
      name: c.name,
      groupName: c.scope === "personal" ? "My personal" : c.groupName,
      groupKind: c.groupKind,
      scope: c.scope,
      icon: c.icon,
      color: c.color,
    });
  }
  return { categoryOptions, categoryLabels, othersLabels };
}

/**
 * The labels that go to the browser with `shown`: the person's own, and another member's personal category ("<Name>'s personal") only when
 * something shown has it. The whole list would tell how many of them there are.
 */
export function labelsFor(catalog: Awaited<ReturnType<typeof getCategoryCatalog>>, shown: unknown): Record<string, string> {
  const others = Object.entries(catalog.othersLabels);
  if (!others.length) return catalog.categoryLabels;
  const text = JSON.stringify(shown);
  return { ...catalog.categoryLabels, ...Object.fromEntries(others.filter(([id]) => text.includes(id))) };
}
