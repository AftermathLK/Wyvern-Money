import "server-only";
import { eq, sql } from "drizzle-orm";
import { AuthorizationError, hasAccess, isAdmin, listAccessibleAccounts, requireTransactionAccess, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { aiSettings, type AccountClass } from "@/lib/db/schema";
import {
  findLikelyTransfers,
  findPairSuggestions,
  loadTransferSettings,
  type TransferSettings,
  type TxBrief,
} from "@/lib/finance/transfers";
import type { TransferVerdict } from "@/lib/db/schema";
import { LIABILITY_CLASSES } from "./reports";

/** Manual linking looks further than suggestions: a statement can be paid weeks after it posts. */
export const LINK_SEARCH_DAYS = 45;

export interface TransferRowView extends TxBrief {
  accountName: string;
  accountClass: AccountClass;
  currency: string;
}

export interface PairView {
  out: TransferRowView;
  in: TransferRowView;
  gap: number;
  verdict: TransferVerdict | null;
  /** Editor (or owner) on both accounts. */
  canLink: boolean;
}

export interface SingleView extends TransferRowView {
  verdict: TransferVerdict | null;
  liability: boolean;
  canEdit: boolean;
}

export interface LinkedView {
  out: TransferRowView;
  in: TransferRowView;
  gap: number;
  /** Linked by a person (vs automatically). */
  byPerson: boolean;
  canUnlink: boolean;
}

export interface TransfersPageData {
  settings: TransferSettings;
  canEditSettings: boolean;
  aiReady: boolean;
  pairs: PairView[];
  singles: SingleView[];
  linked: LinkedView[];
  linkedTotal: number;
}

async function accountContext(auth: AuthContext) {
  const accounts = await listAccessibleAccounts(auth, "all");
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const view = (t: TxBrief): TransferRowView => {
    const a = byId.get(t.accountId)!;
    return { ...t, accountName: a.customName || a.name, accountClass: a.accountClass, currency: a.currency };
  };
  const editable = (accountId: string) => hasAccess(byId.get(accountId)?.accessLevel, "editor");
  return { accounts, byId, view, editable };
}

export async function getTransfersPageData(auth: AuthContext): Promise<TransfersPageData> {
  const householdId = auth.user.householdId;
  const [settings, ai, ctx] = await Promise.all([
    loadTransferSettings(db, householdId),
    db.query.aiSettings.findFirst({ where: eq(aiSettings.householdId, householdId) }),
    accountContext(auth),
  ]);
  const ids = ctx.accounts.map((a) => a.id);
  const liabilityIds = ctx.accounts.filter((a) => LIABILITY_CLASSES.has(a.accountClass)).map((a) => a.id);

  const [pairRows, singleRows, linkedRows, linkedCount] = await Promise.all([
    findPairSuggestions(db, householdId, ids, { suggestDays: settings.suggestDays, limit: 200 }),
    findLikelyTransfers(db, householdId, ids, liabilityIds, { limit: 300 }),
    ids.length ? linkedPairs(householdId, ids, 100) : Promise.resolve([]),
    ids.length ? countLinked(householdId, ids) : Promise.resolve(0),
  ]);

  const inPairs = new Set(pairRows.flatMap((p) => [p.out.id, p.in.id]));
  return {
    settings,
    canEditSettings: isAdmin(auth),
    aiReady: !!(ai?.enabled && ai.baseUrl && ai.model),
    pairs: pairRows.map((p) => ({
      out: ctx.view(p.out),
      in: ctx.view(p.in),
      gap: p.gap,
      verdict: p.verdict,
      canLink: ctx.editable(p.out.accountId) && ctx.editable(p.in.accountId),
    })),
    singles: singleRows
      .filter((s) => !inPairs.has(s.id))
      .map((s) => ({ ...ctx.view(s), verdict: s.verdict, liability: s.liability, canEdit: ctx.editable(s.accountId) })),
    linked: linkedRows.map((p) => ({
      out: ctx.view(p.out),
      in: ctx.view(p.in),
      gap: p.gap,
      byPerson: p.byPerson,
      canUnlink: ctx.editable(p.out.accountId) && ctx.editable(p.in.accountId),
    })),
    linkedTotal: linkedCount,
  };
}

const idList = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** Linked pairs where the caller can see both sides, newest first. */
async function linkedPairs(householdId: string, ids: string[], limit: number) {
  const rows = await db.execute<{
    o_id: string; o_acc: string; o_date: string; o_amt: string | number; o_payee: string; o_desc: string;
    i_id: string; i_acc: string; i_date: string; i_amt: string | number; i_payee: string; i_desc: string;
    gap: number; by_person: boolean;
  }>(sql`
    select o.id as o_id, o.account_id as o_acc, o.date::text as o_date, o.amount_cents as o_amt, o.payee as o_payee, o.raw_description as o_desc,
           i.id as i_id, i.account_id as i_acc, i.date::text as i_date, i.amount_cents as i_amt, i.payee as i_payee, i.raw_description as i_desc,
           abs(o.date - i.date) as gap, (o.transfer_user_set or i.transfer_user_set) as by_person
    from transactions o
    join transactions i on i.id = o.transfer_pair_id
    where o.household_id = ${householdId}::uuid
      and o.amount_cents < 0
      and o.account_id in (${idList(ids)}) and i.account_id in (${idList(ids)})
    order by greatest(o.date, i.date) desc, o.id
    limit ${limit}
  `);
  return rows.map((r) => ({
    out: { id: r.o_id, accountId: r.o_acc, date: r.o_date, amountCents: Number(r.o_amt), payee: r.o_payee, description: r.o_desc },
    in: { id: r.i_id, accountId: r.i_acc, date: r.i_date, amountCents: Number(r.i_amt), payee: r.i_payee, description: r.i_desc },
    gap: Number(r.gap),
    byPerson: r.by_person,
  }));
}

async function countLinked(householdId: string, ids: string[]) {
  const rows = await db.execute<{ n: number }>(sql`
    select count(*)::int as n
    from transactions o
    join transactions i on i.id = o.transfer_pair_id
    where o.household_id = ${householdId}::uuid and o.amount_cents < 0
      and o.account_id in (${idList(ids)}) and i.account_id in (${idList(ids)})
  `);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Rows the caller could link `transactionId` to: the opposite amount, in another account they can
 * edit, unpaired, within LINK_SEARCH_DAYS, closest date first.
 */
export async function getLinkCandidates(auth: AuthContext, transactionId: string): Promise<{ source: TransferRowView; candidates: (TransferRowView & { gap: number })[] }> {
  const { transaction: tx } = await requireTransactionAccess(auth, transactionId, "editor");
  const ctx = await accountContext(auth);
  if (!ctx.byId.has(tx.accountId)) throw new AuthorizationError("Rows of an archived or merged account can't be linked.");
  const source = ctx.view({ id: tx.id, accountId: tx.accountId, date: tx.date, amountCents: tx.amountCents, payee: tx.payee, description: tx.rawDescription });
  const targets = ctx.accounts.filter((a) => a.id !== tx.accountId && hasAccess(a.accessLevel, "editor")).map((a) => a.id);
  if (!targets.length) return { source, candidates: [] };
  const rows = await db.execute<{ id: string; account_id: string; date: string; amount_cents: string | number; payee: string; raw_description: string; gap: number }>(sql`
    select t.id, t.account_id, t.date::text as date, t.amount_cents, t.payee, t.raw_description, abs(t.date - ${tx.date}::date) as gap
    from transactions t
    where t.household_id = ${auth.user.householdId}::uuid
      and t.account_id in (${idList(targets)})
      and t.amount_cents = ${-tx.amountCents}
      and t.date between ${tx.date}::date - ${LINK_SEARCH_DAYS}::int and ${tx.date}::date + ${LINK_SEARCH_DAYS}::int
      and t.transfer_pair_id is null and t.is_split = false and t.status <> 'pending'
    order by gap asc, t.date desc
    limit 25
  `);
  return {
    source,
    candidates: rows.map((r) => ({
      ...ctx.view({ id: r.id, accountId: r.account_id, date: r.date, amountCents: Number(r.amount_cents), payee: r.payee, description: r.raw_description }),
      gap: Number(r.gap),
    })),
  };
}

/** Accounts whose rows the AI may read when this person asks: shared ones they can edit, and their own personal ones. */
export async function aiTransferAccountIds(auth: AuthContext): Promise<{ all: string[]; liability: string[] }> {
  const accounts = (await listAccessibleAccounts(auth, "all")).filter((a) => hasAccess(a.accessLevel, "editor"));
  return { all: accounts.map((a) => a.id), liability: accounts.filter((a) => LIABILITY_CLASSES.has(a.accountClass)).map((a) => a.id) };
}

