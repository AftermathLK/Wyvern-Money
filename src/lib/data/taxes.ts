import "server-only";
import { sql } from "drizzle-orm";
import { hasAccess, listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import type { ISODate } from "@/lib/dates";
import { db } from "@/lib/db";
import type { AccountClass, CategoryGroupKind, TaxLine } from "@/lib/db/schema";
import {
  sectionTotal,
  suggestTaxLine,
  summarizeTaxYear,
  TAX_SECTIONS,
  type PlacedRow,
  type TaxRow,
  type TaxSection,
} from "@/lib/finance/tax";
import { toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { getCategoryIndex } from "./reports";

/**
 * Reads for the Taxes page. Rows come from `listAccessibleAccounts(auth, scope)` with archived
 * accounts included (a closed account still had last year's interest); category tax lines only from
 * categories the viewer may see (another member's personal category never places a row).
 */

export interface TaxRowView extends PlacedRow {
  accountName: string;
  categoryLabel: string | null;
  /** The viewer may change its tax line (editor on its account). */
  editable: boolean;
}

export interface TaxLineView {
  line: TaxLine;
  cents: Cents;
  rows: TaxRowView[];
}

export interface TaxCategorySetup {
  id: string;
  name: string;
  groupName: string;
  groupKind: CategoryGroupKind;
  scope: "family" | "personal";
  isHidden: boolean;
  taxLine: TaxLine | null;
  /** A line the name suggests, when it has none yet. */
  suggestion: TaxLine | null;
  /** Line items in this category in the year (in the viewer's accounts). */
  rowCount: number;
}

export interface TaxPageData {
  year: number;
  years: number[];
  from: ISODate;
  to: ISODate;
  /** The year isn't over yet. */
  partial: boolean;
  lines: TaxLineView[];
  totals: Record<TaxSection, Cents>;
  duplicates: number;
  retirementRows: number;
  accountCount: number;
  categories: TaxCategorySetup[];
}

function idList(ids: string[]) {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

interface RawRow extends Record<string, unknown> {
  transaction_id: string;
  date: string;
  account_id: string;
  category_id: string | null;
  amount_cents: string | number;
  payee: string;
  tags: string[] | null;
  is_transfer: boolean;
  is_excluded: boolean;
  provider_category: string | null;
  is_split_line: boolean;
}

/** Un-split transactions plus each line of a split one (with its parent's tags and flags). */
async function yearRows(ids: string[], from: ISODate, to: ISODate, classOf: Map<string, AccountClass>): Promise<TaxRow[]> {
  if (!ids.length) return [];
  const list = idList(ids);
  const rows = await db.execute<RawRow>(sql`
    select t.id as transaction_id, t.date::text as date, t.account_id, t.category_id, t.amount_cents, t.payee,
      t.tags, t.is_transfer, t.is_excluded, t.provider_category, false as is_split_line
    from transactions t
    where t.account_id in (${list}) and t.date between ${from}::date and ${to}::date and not t.is_split
    union all
    select t.id, t.date::text, t.account_id, s.category_id, s.amount_cents, t.payee,
      t.tags, t.is_transfer, t.is_excluded, t.provider_category, true
    from transaction_splits s join transactions t on t.id = s.transaction_id
    where t.account_id in (${list}) and t.date between ${from}::date and ${to}::date and t.is_split
  `);
  return rows.map((r) => ({
    transactionId: r.transaction_id,
    date: r.date as ISODate,
    accountId: r.account_id,
    accountClass: classOf.get(r.account_id) ?? "other_asset",
    amountCents: toCents(r.amount_cents),
    payee: r.payee,
    categoryId: r.category_id,
    tags: r.tags ?? [],
    isTransfer: r.is_transfer,
    isExcluded: r.is_excluded,
    providerCategory: r.provider_category,
    isSplitLine: r.is_split_line,
  }));
}

async function yearsWithData(ids: string[]): Promise<number[]> {
  if (!ids.length) return [];
  const rows = await db.execute<{ y: number }>(sql`
    select distinct extract(year from t.date)::int as y from transactions t where t.account_id in (${idList(ids)})
  `);
  return rows.map((r) => Number(r.y));
}

export async function getTaxPageData(
  auth: AuthContext,
  scope: Scope,
  q: { year: number; today: ISODate; defaultYear: number },
): Promise<TaxPageData> {
  const [accessible, index] = await Promise.all([listAccessibleAccounts(auth, scope, { includeArchived: true }), getCategoryIndex(auth)]);
  const accounts = accessible.filter((a) => !a.foreign); // the lines add up in one currency
  const ids = accounts.map((a) => a.id);
  const from = `${q.year}-01-01` as ISODate;
  const to = `${q.year}-12-31` as ISODate;
  const classOf = new Map(accounts.map((a) => [a.id, a.accountClass]));
  const accountName = new Map(accounts.map((a) => [a.id, a.customName || a.name]));
  const canEdit = new Set(accounts.filter((a) => hasAccess(a.accessLevel, "editor")).map((a) => a.id));
  const [rows, dataYears] = await Promise.all([yearRows(ids, from, to, classOf), yearsWithData(ids)]);

  const categoryLine = (id: string) => index.get(id)?.taxLine ?? null;
  const summary = summarizeTaxYear(rows, categoryLine);
  const lines: TaxLineView[] = summary.lines.map((l) => ({
    ...l,
    rows: l.rows.map((r) => ({
      ...r,
      accountName: accountName.get(r.accountId) ?? "Account",
      categoryLabel: r.categoryId ? (index.get(r.categoryId)?.label ?? null) : null,
      editable: canEdit.has(r.accountId),
    })),
  }));

  const thisYear = Number(q.today.slice(0, 4));
  const years = [...new Set([...dataYears, q.defaultYear, q.year])].filter((y) => y <= thisYear).sort((a, b) => b - a);

  const rowCount = new Map<string, number>();
  for (const r of rows) {
    if (r.categoryId && !r.isExcluded) rowCount.set(r.categoryId, (rowCount.get(r.categoryId) ?? 0) + 1);
  }
  const categories: TaxCategorySetup[] = [...index.values()]
    .filter((c) => c.mine && (!c.isHidden || c.taxLine || rowCount.has(c.id)))
    .map((c) => ({
      id: c.id,
      name: c.name,
      groupName: c.groupName,
      groupKind: c.groupKind,
      scope: c.scope,
      isHidden: c.isHidden,
      taxLine: c.taxLine,
      suggestion: c.taxLine ? null : suggestTaxLine(c.name, c.groupKind),
      rowCount: rowCount.get(c.id) ?? 0,
    }));

  const totals = Object.fromEntries(TAX_SECTIONS.map((s) => [s.id, sectionTotal(summary, s.id)])) as Record<TaxSection, Cents>;
  return {
    year: q.year,
    years,
    from,
    to,
    partial: q.today <= to,
    lines,
    totals,
    duplicates: summary.duplicates,
    retirementRows: summary.retirementRows,
    accountCount: accounts.length,
    categories,
  };
}
