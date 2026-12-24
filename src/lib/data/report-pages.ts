// Cron-safe (no `server-only`): the books check (`src/lib/books/check.ts`) reads these as each person.
import { sql } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { addDays, type ISODate, type ISOMonth } from "@/lib/dates";
import { cashFlowAccounts } from "@/lib/finance/cash-flow";
import { db } from "@/lib/db";
import {
  cashFlowReport,
  categoryMatrix,
  merchantRows,
  merchantSummary,
  resolveRange,
  rowIdentity,
  UNCATEGORIZED_KEY,
  yoyCategories,
  yoyMonths,
  yoyWindow,
  type CashFlowReport,
  type CategoryMatrix,
  type FlowView,
  type KindOf,
  type MerchantRow,
  type MerchantSummary,
  type ReportPeriod,
  type ReportRange,
  type YoyComparison,
  type YoyMonth,
  type YoyWindow,
} from "@/lib/finance/reports";
import {
  customReport,
  drillItems,
  reportTags,
  type CustomContext,
  type CustomDefinition,
  type CustomItem,
  type CustomReport,
} from "@/lib/finance/custom-report";
import { moneyFlow, type MoneyFlow } from "@/lib/finance/money-flow";
import { detectFee, FEE_SQL_PREFILTER, feeSummary, isHomeLoan, type FeeItem, type FeeSummary } from "@/lib/finance/fees";
import { toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";
import { flowsByCategory, flowsByMonthCategory, getCategoryIndex, lineItemsSql, type CategoryMeta } from "./reports";

/**
 * Reads for the Reports pages. Every one starts from `listAccessibleAccounts(auth, scope)`, so a
 * report holds exactly the accounts the viewer can see in the current scope, and category labels
 * come from `getCategoryIndex` (other members' personal categories masked).
 */

export interface ReportQuery {
  period: ReportPeriod;
  month: ISOMonth;
  today: ISODate;
}

interface Base {
  accounts: AccessibleAccount[];
  ids: string[];
  index: Map<string, CategoryMeta>;
  kindOf: KindOf;
  firstDataMonth: ISOMonth | null;
}

/** The scope's accounts that count in cash flow (investment and retirement ones only when turned in), and the categories. */
async function base(auth: AuthContext, scope: Scope): Promise<Base> {
  const [accessible, index] = await Promise.all([listAccessibleAccounts(auth, scope), getCategoryIndex(auth)]);
  const accounts = cashFlowAccounts(accessible);
  const ids = accounts.map((a) => a.id);
  let firstDataMonth: ISOMonth | null = null;
  if (ids.length) {
    const rows = await db.execute<{ m: string | null }>(sql`
      select to_char(min(t.date), 'YYYY-MM') as m from transactions t
      where t.account_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
        and not t.is_transfer and not t.is_excluded
    `);
    firstDataMonth = rows[0]?.m ?? null;
  }
  const kindOf: KindOf = (id) => (id ? (index.get(id)?.groupKind ?? null) : null);
  return { accounts, ids, index, kindOf, firstDataMonth };
}

export interface ReportMeta {
  range: ReportRange;
  accountCount: number;
}

// -------------------------------------------------------------------------------------------------
// Cash flow and categories
// -------------------------------------------------------------------------------------------------

export async function getCashFlowReport(auth: AuthContext, scope: Scope, q: ReportQuery): Promise<ReportMeta & { report: CashFlowReport }> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  const flows = await flowsByMonthCategory(b.ids, range.from, range.to);
  return {
    range,
    accountCount: b.ids.length,
    report: cashFlowReport(range, flows, b.kindOf),
  };
}

export async function getCategoryReport(
  auth: AuthContext,
  scope: Scope,
  q: ReportQuery & { view: FlowView },
): Promise<ReportMeta & { matrix: CategoryMatrix }> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  const flows = await flowsByMonthCategory(b.ids, range.from, range.to);
  return {
    range,
    accountCount: b.ids.length,
    matrix: categoryMatrix(range, flows, b.index, q.view),
  };
}

// -------------------------------------------------------------------------------------------------
// Flow: the Sankey and the spending treemap
// -------------------------------------------------------------------------------------------------

export interface FlowTile {
  key: string;
  label: string;
  total: Cents;
  /** Where its transactions are listed, or null (another member's pooled personal row). */
  href: string | null;
}

export interface FlowTreeGroup {
  key: string;
  label: string;
  /** Index into the categorical hues: the group's place among the spending groups the viewer sees, never its rank. */
  hue: number | null;
  total: Cents;
  rows: FlowTile[];
}

export interface FlowReport extends ReportMeta {
  flow: MoneyFlow;
  /** The Categories report's spending view for the same months, grouped. */
  spending: { total: Cents; groups: FlowTreeGroup[] };
}

const HUES = 6;

export async function getFlowReport(auth: AuthContext, scope: Scope, q: ReportQuery): Promise<FlowReport> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  const flows = await flowsByMonthCategory(b.ids, range.from, range.to);
  const flow = moneyFlow(flows, b.kindOf, (id) => rowIdentity(id, id ? b.index.get(id) : undefined));
  const matrix = categoryMatrix(range, flows, b.index, "spending");

  // A spending group keeps its hue whatever this period holds: its place among the viewer's own and family groups.
  const spendingGroups = [
    ...new Map(
      [...b.index.values()]
        .filter((c) => c.mine && (c.groupKind === "fixed" || c.groupKind === "variable"))
        .map((c) => [c.groupId, c] as const),
    ).values(),
  ].sort((x, y) => x.groupSort - y.groupSort || x.groupName.localeCompare(y.groupName));
  const hueOf = new Map(spendingGroups.map((c, i) => [c.groupId, i < HUES ? i : null]));

  return {
    range,
    accountCount: b.ids.length,
    flow,
    spending: {
      total: matrix.total,
      groups: matrix.groups.map((g) => ({
        key: g.key,
        label: g.label,
        hue: hueOf.get(g.key) ?? null,
        total: g.total,
        rows: g.rows.map((r) => ({
          key: r.key,
          label: r.label,
          total: r.total,
          href:
            r.uncategorized ? "/transactions?filter=uncategorized" : r.masked || r.categoryIds.length !== 1 ? null : `/transactions?category=${r.categoryIds[0]}`,
        })),
      })),
    },
  };
}

// -------------------------------------------------------------------------------------------------
// Year over year
// -------------------------------------------------------------------------------------------------

export interface YoyReport {
  window: YoyWindow;
  months: YoyMonth[];
  comparison: YoyComparison;
  /** First month with any transaction: a comparison reaching before it is missing data. */
  firstDataMonth: ISOMonth | null;
  accountCount: number;
}

export async function getYoyReport(
  auth: AuthContext,
  scope: Scope,
  q: { month: ISOMonth; today: ISODate; view: FlowView },
): Promise<YoyReport> {
  const b = await base(auth, scope);
  const w = yoyWindow(q.month, q.today);
  const [monthly, thisFlows, lastFlows] = await Promise.all([
    flowsByMonthCategory(b.ids, w.lastFrom, w.thisTo),
    flowsByCategory(b.ids, w.thisFrom, w.thisTo),
    flowsByCategory(b.ids, w.lastFrom, w.lastTo),
  ]);
  return {
    window: w,
    months: yoyMonths(w, monthly, b.kindOf, q.view),
    comparison: yoyCategories(thisFlows, lastFlows, b.index, q.view),
    firstDataMonth: b.firstDataMonth,
    accountCount: b.ids.length,
  };
}

// -------------------------------------------------------------------------------------------------
// Merchants
// -------------------------------------------------------------------------------------------------

/** A line item's merchant: the normalized merchant key, else its payee. */
const MERCHANT_KEY = sql`coalesce(nullif(i.merchant_key, ''), 'payee:' || lower(i.payee))`;

/** The list is capped; the CSV holds every merchant. */
export const MERCHANT_LIST_LIMIT = 500;

export async function getMerchantReport(
  auth: AuthContext,
  scope: Scope,
  q: ReportQuery,
): Promise<ReportMeta & { rows: MerchantRow[]; totalCents: Cents; givenBack: { count: number; cents: Cents } }> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  if (!b.ids.length) return { range, accountCount: 0, rows: [], totalCents: 0, givenBack: { count: 0, cents: 0 } };
  const groups = await db.execute<{
    key: string;
    name: string;
    category_id: string | null;
    inflow: string;
    outflow: string;
    net: string;
    n: string;
    n_out: string;
    last_date: string;
  }>(sql`
    with k as (
      select ${MERCHANT_KEY} as key, i.payee, i.category_id, i.amount_cents, i.date
      from ${lineItemsSql(b.ids, range.from, range.to)} i
    ),
    names as (select key, mode() within group (order by payee) as name from k group by key)
    select k.key, n.name, k.category_id,
      coalesce(sum(case when k.amount_cents > 0 then k.amount_cents else 0 end), 0)::text as inflow,
      coalesce(sum(case when k.amount_cents < 0 then k.amount_cents else 0 end), 0)::text as outflow,
      coalesce(sum(k.amount_cents), 0)::text as net,
      count(*)::text as n,
      count(*) filter (where k.amount_cents < 0)::text as n_out,
      max(k.date)::text as last_date
    from k join names n on n.key = k.key
    group by k.key, n.name, k.category_id
  `);
  const names = new Map(groups.map((g) => [g.key, g.name]));
  const { rows, totalCents, givenBack } = merchantRows(
    groups.map((g) => ({
      key: g.key,
      categoryId: g.category_id,
      inflow: toCents(g.inflow),
      outflow: toCents(g.outflow),
      net: toCents(g.net),
      count: Number(g.n),
      outCount: Number(g.n_out),
      lastDate: g.last_date,
    })),
    names,
    b.kindOf,
  );
  return { range, accountCount: b.ids.length, rows, totalCents, givenBack };
}

export interface MerchantItemView {
  id: string;
  date: ISODate;
  payee: string;
  accountName: string;
  categoryLabel: string;
  amountCents: Cents;
}

export interface MerchantDetail extends ReportMeta {
  key: string;
  name: string;
  summary: MerchantSummary;
  /** Newest first: the merchant's line items in the period (spending and refunds alike). */
  items: MerchantItemView[];
}

/** One merchant (by the key from the list) in the period, or null when it has nothing there. */
export async function getMerchantDetail(auth: AuthContext, scope: Scope, q: ReportQuery & { key: string }): Promise<MerchantDetail | null> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  if (!b.ids.length) return null;
  const rows = await db.execute<{
    transaction_id: string;
    date: string;
    payee: string;
    account_id: string;
    category_id: string | null;
    amount_cents: string;
  }>(sql`
    select i.transaction_id, i.date::text as date, i.payee, i.account_id, i.category_id, i.amount_cents::text as amount_cents
    from ${lineItemsSql(b.ids, range.from, range.to)} i
    where ${MERCHANT_KEY} = ${q.key}
    order by i.date desc, i.transaction_id
  `);
  if (!rows.length) return null;

  const items = rows.map((r) => ({
    transactionId: r.transaction_id,
    date: r.date,
    payee: r.payee,
    accountId: r.account_id,
    categoryId: r.category_id,
    amountCents: toCents(r.amount_cents),
  }));
  const counts = new Map<string, number>();
  for (const it of items) counts.set(it.payee, (counts.get(it.payee) ?? 0) + 1);
  const name = [...counts].sort((a, b2) => b2[1] - a[1] || a[0].localeCompare(b2[0]))[0][0];
  const accountName = new Map(b.accounts.map((a) => [a.id, a.customName || a.name]));
  return {
    range,
    accountCount: b.ids.length,
    key: q.key,
    name,
    summary: merchantSummary(range, items, b.index),
    items: items.map((it, i) => ({
      // Split children share their parent's id: keep keys unique.
      id: `${it.transactionId}:${i}`,
      date: it.date,
      payee: it.payee,
      accountName: accountName.get(it.accountId) ?? "Account",
      categoryLabel: rowIdentity(it.categoryId, it.categoryId ? b.index.get(it.categoryId) : undefined).label,
      amountCents: it.amountCents,
    })),
  };
}

// -------------------------------------------------------------------------------------------------
// Fees and interest
// -------------------------------------------------------------------------------------------------

/** The fee page lists this many rows; the CSV has every one. */
export const FEE_LIST_LIMIT = 200;

export interface FeeItemView extends FeeItem {
  accountName: string;
  /** The viewer may say it isn't a fee, or which kind it is. */
  editable: boolean;
}

export interface FeeReport extends ReportMeta {
  summary: FeeSummary;
  /** Newest first. */
  items: FeeItemView[];
  accountNames: Record<string, string>;
}

/**
 * Fee and interest rows of these accounts between two days (transfers and excluded rows left out), found by
 * `detectFee`. Postgres only narrows the rows down (`FEE_SQL_PREFILTER`, bank fee categories, `fee:` tags).
 */
export async function loadFeeItems(accounts: AccessibleAccount[], from: ISODate, to: ISODate): Promise<FeeItem[]> {
  if (!accounts.length) return [];
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows = await db.execute<{
    id: string;
    date: string;
    account_id: string;
    payee: string;
    raw_description: string;
    amount_cents: string;
    provider_category: string | null;
    tags: string[] | null;
  }>(sql`
    select t.id, t.date::text as date, t.account_id, t.payee, t.raw_description, t.amount_cents::text as amount_cents,
      t.provider_category, t.tags
    from transactions t
    where t.account_id in (${sql.join(
      accounts.map((a) => sql`${a.id}::uuid`),
      sql`, `,
    )}) and t.date between ${from}::date and ${to}::date
      and not t.is_transfer and not t.is_excluded and t.amount_cents <> 0
      and (t.raw_description ~* ${FEE_SQL_PREFILTER} or t.payee ~* ${FEE_SQL_PREFILTER}
        or t.provider_category like 'BANK\_FEES%'
        or exists (select 1 from unnest(t.tags) g where lower(trim(g)) like 'fee:%'))
    order by t.date desc, t.id
  `);
  const homeLoan = new Map(accounts.map((a) => [a.id, isHomeLoan(a)]));
  const out: FeeItem[] = [];
  for (const r of rows) {
    const account = byId.get(r.account_id)!;
    const amountCents = toCents(r.amount_cents);
    const m = detectFee({
      description: r.raw_description,
      payee: r.payee,
      amountCents,
      accountClass: account.accountClass,
      homeLoan: homeLoan.get(r.account_id) ?? false,
      providerCategory: r.provider_category,
      tags: r.tags ?? [],
    });
    if (m) out.push({ transactionId: r.id, date: r.date, accountId: r.account_id, payee: r.payee, amountCents, ...m });
  }
  return out;
}

/** Reports → Fees: what fees and interest cost over the period, in the viewer's accounts in `scope`. */
export async function getFeeReport(auth: AuthContext, scope: Scope, q: ReportQuery): Promise<FeeReport> {
  const b = await base(auth, scope);
  const range = resolveRange(q.period, q.month, q.today, b.firstDataMonth);
  const items = await loadFeeItems(b.accounts, range.from, range.to);
  const accountNames = Object.fromEntries(b.accounts.map((a) => [a.id, a.customName || a.name]));
  const level = new Map(b.accounts.map((a) => [a.id, a.accessLevel]));
  return {
    range,
    accountCount: b.ids.length,
    summary: feeSummary(items, range.months),
    items: items.map((it) => ({ ...it, accountName: accountNames[it.accountId] ?? "Account", editable: level.get(it.accountId) !== "viewer" })),
    accountNames,
  };
}

// -------------------------------------------------------------------------------------------------
// Custom reports
// -------------------------------------------------------------------------------------------------

/** Most lines listed under a clicked row; the page says when there are more. */
export const CUSTOM_DRILL_LIMIT = 500;

export interface CustomDrill {
  key: string;
  label: string;
  /** Another member's pooled personal categories: counted, never listed. */
  hidden: boolean;
  items: MerchantItemView[];
  total: number;
  cut: boolean;
}

export interface CustomReportView extends ReportMeta {
  report: CustomReport;
  drill: CustomDrill | null;
}

async function customLines(ids: string[], from: ISODate, to: ISODate): Promise<CustomItem[]> {
  if (!ids.length) return [];
  const rows = await db.execute<{
    transaction_id: string;
    date: string;
    account_id: string;
    category_id: string | null;
    amount_cents: string;
    key: string;
    payee: string;
    tags: string[] | null;
  }>(sql`
    select i.transaction_id, i.date::text as date, i.account_id, i.category_id, i.amount_cents::text as amount_cents,
      ${MERCHANT_KEY} as key, i.payee, i.tags
    from ${lineItemsSql(ids, from, to)} i
    order by i.date desc, i.transaction_id
  `);
  return rows.map((r) => ({
    transactionId: r.transaction_id,
    date: r.date,
    accountId: r.account_id,
    categoryId: r.category_id,
    amountCents: toCents(r.amount_cents),
    merchantKey: r.key,
    payee: r.payee,
    tags: reportTags(r.tags ?? []),
  }));
}

/** A custom report over the viewer's accounts in `scope`, and the lines behind `drill` when a row was clicked. */
export async function getCustomReport(
  auth: AuthContext,
  scope: Scope,
  def: CustomDefinition,
  q: { month: ISOMonth; today: ISODate; drill?: string | null },
): Promise<CustomReportView> {
  const b = await base(auth, scope);
  const range = resolveRange(def.period, q.month, q.today, b.firstDataMonth);
  const items = await customLines(b.ids, range.from, range.to);
  const accountName = new Map(b.accounts.map((a) => [a.id, a.customName || a.name]));
  const ctx: CustomContext = {
    kindOf: b.kindOf,
    category: (id) => b.index.get(id),
    accountName: (id) => accountName.get(id) ?? "Account",
    months: range.months,
  };
  const report = customReport(def, items, ctx);
  let drill: CustomDrill | null = null;
  const row = q.drill ? report.rows.find((r) => r.key === q.drill) : undefined;
  if (row) {
    const lines = row.drill ? drillItems(def, items, ctx, row.key) : null;
    drill = {
      key: row.key,
      label: row.label,
      hidden: lines === null,
      total: lines?.length ?? 0,
      cut: (lines?.length ?? 0) > CUSTOM_DRILL_LIMIT,
      // Each line as the bank shows it (money out negative), like Transactions.
      items: (lines ?? []).slice(0, CUSTOM_DRILL_LIMIT).map(({ item }, i) => ({
        id: `${item.transactionId}:${i}`,
        date: item.date,
        payee: item.payee,
        accountName: ctx.accountName(item.accountId),
        categoryLabel: rowIdentity(item.categoryId, item.categoryId ? b.index.get(item.categoryId) : undefined).label,
        amountCents: item.amountCents,
      })),
    };
  }
  return { range, accountCount: b.ids.length, report, drill };
}

export interface CustomChoice {
  value: string;
  label: string;
  /** Category choices: their group, for headings. */
  group?: string;
}

export interface CustomChoices {
  accounts: CustomChoice[];
  categories: CustomChoice[];
  merchants: CustomChoice[];
  tags: CustomChoice[];
}

/** Merchants and tags offered: the most used over this many days. */
const CHOICE_DAYS = 730;
const MERCHANT_CHOICES = 300;
const TAG_CHOICES = 200;

/**
 * What the filters can pick from, for the viewer in `scope`: their accounts, their own and family categories (another
 * member's personal ones are never offered), and the merchants and tags of those accounts. A family report passes
 * "family", so it can only ever name shared things.
 */
export async function getCustomChoices(auth: AuthContext, scope: Scope, today: ISODate): Promise<CustomChoices> {
  const b = await base(auth, scope);
  const family = scope === "family";
  const categories: CustomChoice[] = [
    { value: UNCATEGORIZED_KEY, label: "Uncategorized", group: "" },
    ...[...b.index.values()]
      .filter((c) => c.mine && (!family || c.scope === "family"))
      .sort((x, y) => x.groupSort - y.groupSort || x.groupName.localeCompare(y.groupName) || x.sort - y.sort || x.name.localeCompare(y.name))
      .map((c) => ({ value: c.id, label: c.isHidden ? `${c.name} (hidden)` : c.name, group: c.groupName })),
  ];
  let merchants: CustomChoice[] = [];
  let tags: CustomChoice[] = [];
  if (b.ids.length) {
    const from = addDays(today, -CHOICE_DAYS);
    const m = await db.execute<{ key: string; payee: string }>(sql`
      select key, (array_agg(payee order by date desc))[1] as payee from (
        select ${MERCHANT_KEY} as key, i.payee, i.date from ${lineItemsSql(b.ids, from, today)} i
      ) x group by key order by count(*) desc, key limit ${MERCHANT_CHOICES}
    `);
    merchants = m.map((r) => ({ value: r.key, label: r.payee })).sort((x, y) => x.label.localeCompare(y.label));
    const t = await db.execute<{ tag: string }>(sql`
      select tag from (
        select lower(trim(unnest(i.tags))) as tag from ${lineItemsSql(b.ids, from, today)} i
      ) x where tag <> '' and tag not like 'tax:%' and tag not like 'fee:%' group by tag order by count(*) desc, tag limit ${TAG_CHOICES}
    `);
    tags = t.map((r) => ({ value: r.tag, label: `#${r.tag}` })).sort((x, y) => x.value.localeCompare(y.value));
  }
  return {
    accounts: b.accounts.map((a) => ({ value: a.id, label: a.customName || a.name })),
    categories,
    merchants,
    tags,
  };
}
