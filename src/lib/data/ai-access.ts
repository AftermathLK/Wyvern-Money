// Cron-safe (no `server-only`): the books check calls the AI tools as each person.
import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import { transactions, transactionSplits } from "@/lib/db/schema";
import type { Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { getCategoryIndex } from "./reports";

/**
 * Reads for the read-only AI access (`/api/mcp`) that no page already has. Like every read, they start
 * from `listAccessibleAccounts(auth, scope)`, so a token reads exactly what its person sees (shared
 * accounts only when the token leaves personal ones out), and category names come from
 * `getCategoryIndex` (another member's personal categories masked).
 */

export interface AiTxFilter {
  from: ISODate;
  to: ISODate;
  /** Words in the payee, the bank's description or the notes. */
  query: string | null;
  accountId: string | null;
  /** Categories to match (the row's own, or one of its split parts'). */
  categoryIds: string[] | null;
  uncategorized: boolean;
  direction: "in" | "out" | null;
  limit: number;
}

export interface AiTxRow {
  id: string;
  date: string;
  accountName: string;
  payee: string;
  description: string;
  amountCents: Cents;
  currency: string;
  category: string | null;
  status: string;
  isTransfer: boolean;
  isExcluded: boolean;
  needsReview: boolean;
  notes: string | null;
  tags: string[];
  splits: { category: string | null; amountCents: Cents; memo: string | null }[] | null;
}

export async function searchTransactionsForAi(
  auth: AuthContext,
  scope: Scope,
  f: AiTxFilter,
): Promise<{ rows: AiTxRow[]; more: boolean; accountFound: boolean }> {
  const [accessible, index] = await Promise.all([listAccessibleAccounts(auth, scope), getCategoryIndex(auth)]);
  const names = new Map(accessible.map((a) => [a.id, a.customName || a.name]));
  const ids = f.accountId ? (names.has(f.accountId) ? [f.accountId] : []) : [...names.keys()];
  if (!ids.length) return { rows: [], more: false, accountFound: !f.accountId };

  const conds: (SQL | undefined)[] = [
    inArray(transactions.accountId, ids),
    gte(transactions.date, f.from),
    lte(transactions.date, f.to),
  ];
  if (f.query) {
    const like = `%${f.query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(transactions.payee, like), ilike(transactions.rawDescription, like), ilike(transactions.notes, like)));
  }
  if (f.direction === "in") conds.push(gt(transactions.amountCents, 0));
  if (f.direction === "out") conds.push(lt(transactions.amountCents, 0));
  if (f.categoryIds?.length) {
    const list = sql.join(
      f.categoryIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    conds.push(
      or(
        and(eq(transactions.isSplit, false), inArray(transactions.categoryId, f.categoryIds)),
        and(
          eq(transactions.isSplit, true),
          sql`exists (select 1 from transaction_splits s where s.transaction_id = ${transactions.id} and s.category_id in (${list}))`,
        ),
      ),
    );
  }
  if (f.uncategorized) conds.push(isNull(transactions.categoryId), eq(transactions.isSplit, false));

  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      accountId: transactions.accountId,
      payee: transactions.payee,
      rawDescription: transactions.rawDescription,
      amountCents: transactions.amountCents,
      currency: transactions.currency,
      categoryId: transactions.categoryId,
      status: transactions.status,
      isTransfer: transactions.isTransfer,
      isExcluded: transactions.isExcluded,
      needsReview: transactions.needsReview,
      isSplit: transactions.isSplit,
      notes: transactions.notes,
      tags: transactions.tags,
    })
    .from(transactions)
    .where(and(...conds))
    .orderBy(desc(transactions.date), desc(transactions.createdAt), asc(transactions.id))
    .limit(f.limit + 1);
  const more = rows.length > f.limit;
  const page = more ? rows.slice(0, f.limit) : rows;

  const label = (id: string | null) => (id ? (index.get(id)?.label ?? null) : null);
  const splitIds = page.filter((r) => r.isSplit).map((r) => r.id);
  const parts = splitIds.length
    ? await db
        .select({
          transactionId: transactionSplits.transactionId,
          categoryId: transactionSplits.categoryId,
          amountCents: transactionSplits.amountCents,
          memo: transactionSplits.memo,
        })
        .from(transactionSplits)
        .where(inArray(transactionSplits.transactionId, splitIds))
        .orderBy(asc(transactionSplits.sortOrder))
    : [];
  const partsOf = new Map<string, AiTxRow["splits"] & object>();
  for (const p of parts) {
    const list = partsOf.get(p.transactionId) ?? [];
    list.push({ category: label(p.categoryId), amountCents: p.amountCents, memo: p.memo });
    partsOf.set(p.transactionId, list);
  }

  return {
    more,
    accountFound: true,
    rows: page.map((r) => ({
      id: r.id,
      date: r.date,
      accountName: names.get(r.accountId)!,
      payee: r.payee,
      description: r.rawDescription,
      amountCents: r.amountCents,
      currency: r.currency,
      category: r.isSplit ? null : label(r.categoryId),
      status: r.status,
      isTransfer: r.isTransfer,
      isExcluded: r.isExcluded,
      needsReview: r.needsReview,
      notes: r.notes,
      tags: r.tags,
      splits: r.isSplit ? (partsOf.get(r.id) ?? []) : null,
    })),
  };
}
