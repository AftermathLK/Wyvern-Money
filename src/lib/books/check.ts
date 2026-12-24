// Cron-safe, read-only: the books check (`scripts/books-check.ts`). It tests the rules the app's figures
// rest on, reading each person's pages through the same functions the pages use and comparing them with
// plain SQL written separately. Results are counts, months and scopes: never an amount.
import { asc, eq, sql, type SQL } from "drizzle-orm";
import { listAccessibleAccounts, systemAuthFor, type AuthContext } from "@/lib/auth/access";
import { getBudgetMonth, getBudgetYear, getHouseholdSplitSummary } from "@/lib/data/budget";
import { collectionItemAccess, collectionReceiptAccess, getCollectiblesSold, getCollections, getPriceAlerts } from "@/lib/data/collections";
import { getCardsPageData } from "@/lib/data/cards";
import { getForecast } from "@/lib/data/forecast";
import { getInvestmentsPageData } from "@/lib/data/investments";
import { getTargetMix } from "@/lib/data/target-mix";
import { getOverviewData } from "@/lib/data/overview";
import { getPerformanceData } from "@/lib/data/performance";
import { getRecurringPageData } from "@/lib/data/recurring";
import { getRefunds } from "@/lib/data/refunds";
import { lineItemsSql } from "@/lib/data/reports";
import { getTransactionsPageData, REVIEW_LIMIT } from "@/lib/data/transactions";
import { getStatementsPageData } from "@/lib/data/statements";
import { getCashFlowReport, getCategoryReport, getCustomReport, getFeeReport, getFlowReport, getMerchantReport } from "@/lib/data/report-pages";
import { DEFAULT_CUSTOM } from "@/lib/finance/custom-report";
import { addDays, addMonths, monthEnd, monthStart, todayISO, type ISODate, type ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { households, users, type SecurityType } from "@/lib/db/schema";
import { cardTotals, owedOn } from "@/lib/finance/cards";
import { detectFee, feeCost, isHomeLoan } from "@/lib/finance/fees";
import { PERFORMANCE_PERIODS } from "@/lib/finance/performance";
import { BENCHMARK_IDS } from "@/lib/finance/benchmarks";
import { refundForecastDate } from "@/lib/finance/refunds";
import { RETIREMENT_ACCOUNT_CLASSES, retirementAccountsOf, startOf, type RetirementPlan } from "@/lib/finance/retirement";
import { planMix } from "@/lib/finance/target-mix";
import { EXPENSE_MAX_PPM, FEE_GROWTH_DEFAULT_BPS, feeHoldingsOf, fundCosts, isFund, yearlyCostCents } from "@/lib/finance/fund-fees";
import { DIVIDEND_LOOKBACK_DAYS, dividendHoldingsOf, dividendSummary, isCashLike, shiftMonths } from "@/lib/finance/dividends";
import { quoteSymbol } from "@/lib/market/quotes";
import { MCP_TOOLS, type McpContext } from "@/lib/mcp/tools";
import { decimalToScaled, percentBps, toCents, type Cents } from "@/lib/money";
import type { Scope } from "@/lib/scope";

const SCOPES: Scope[] = ["all", "family", "personal"];
/** Months of Budget compared with plain SQL: this one and the two before it. */
const BUDGET_MONTHS = 3;
/** Where a failure is (dates, months, scopes) is listed up to this many times. */
const MAX_WHERE = 5;

export interface Check {
  name: string;
  /** How many things were compared, and what they are ("months", "pairs"). */
  checked: number;
  unit: string;
  failed: number;
  /** Where the failures are (dates, months and scopes only), and whether there are more places. */
  where: string[];
  more: boolean;
}

export interface PersonReport {
  name: string;
  role: string;
  checks: Check[];
}

export interface HouseholdReport {
  name: string;
  today: ISODate;
  checks: Check[];
  people: PersonReport[];
}

class Tally {
  checked = 0;
  failed = 0;
  where: string[] = [];
  more = false;
  constructor(
    readonly name: string,
    readonly unit: string,
  ) {}
  /** One comparison; `where` says where it failed (dates, months, scopes: no amounts). */
  test(ok: boolean, where: string) {
    this.checked++;
    if (ok) return;
    this.failed++;
    if (this.where.includes(where)) return;
    if (this.where.length < MAX_WHERE) this.where.push(where);
    else this.more = true;
  }
  done(): Check {
    return { name: this.name, checked: this.checked, unit: this.unit, failed: this.failed, where: this.where, more: this.more };
  }
}

/** Up to `MAX_WHERE` places from a list fetched with one extra. */
const places = (list: string[] | null) => ({ where: (list ?? []).slice(0, MAX_WHERE), more: (list ?? []).length > MAX_WHERE });

const idList = (ids: string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

// ---- Household-wide: splits, transfers and refunds ---------------------------------------------

/**
 * An expected refund is settled at most once, by a deposit into the charge's own account (an inflow, not a transfer,
 * not before the charge), or by hand with an amount and a day; an open one has no deposit.
 */
async function refundChecks(householdId: string): Promise<Check[]> {
  const [r] = await db.execute<{ total: number; deposit: number; open: number; by_hand: number; twice: number }>(sql`
    select count(*)::int as total,
      count(*) filter (where r.received_transaction_id is not null and (d.id is null or d.account_id <> c.account_id
        or d.amount_cents <= 0 or d.is_transfer or d.date < c.date or d.id = c.id))::int as deposit,
      count(*) filter (where r.status <> 'received' and r.received_transaction_id is not null)::int as open,
      count(*) filter (where r.status = 'received' and (r.received_cents is null or r.received_cents <= 0 or r.received_on is null))::int as by_hand,
      (select count(*)::int from (select received_transaction_id from expected_refunds
        where household_id = ${householdId}::uuid and received_transaction_id is not null
        group by 1 having count(*) > 1) x) as twice
    from expected_refunds r
    join transactions c on c.id = r.transaction_id
    left join transactions d on d.id = r.received_transaction_id
    where r.household_id = ${householdId}::uuid
  `);
  const where = [r.deposit && "a deposit on another account or not an inflow", r.open && "an open one with a deposit", r.by_hand && "a settled one without its amount", r.twice && "one deposit settling two"].filter(
    Boolean,
  ) as string[];
  return [
    {
      name: "Refunds: each settled once, on the charge's own account",
      checked: r.total,
      unit: "refunds",
      failed: r.deposit + r.open + r.by_hand + r.twice,
      where,
      more: false,
    },
  ];
}

// ---- Household-wide: locked statements ----------------------------------------------------------

/**
 * A locked statement still adds up (opening + its transactions = closing, to the cent) after whatever synced, imported,
 * undid, merged or unmerged since; each starts the day after the one before closed, at its closing balance; its rows
 * are posted and in its account, which isn't a merged feed.
 */
async function statementChecks(householdId: string): Promise<Check[]> {
  const [r] = await db.execute<{
    statements: number;
    off: number;
    off_dates: string[] | null;
    follows: number;
    broken: number;
    broken_dates: string[] | null;
    locked_rows: number;
    stray: number;
    bad_accounts: number;
  }>(sql`
    with s as (
      select r.id, r.account_id, r.period_start, r.closing_date, r.opening_balance_cents, r.closing_balance_cents,
        coalesce((select sum(t.amount_cents) from transactions t where t.reconciliation_id = r.id), 0) as rows_cents,
        lag(r.closing_date) over w as prev_closing, lag(r.closing_balance_cents) over w as prev_balance
      from reconciliations r
      where r.household_id = ${householdId}::uuid
      window w as (partition by r.account_id order by r.closing_date)
    )
    select
      (select count(*)::int from s) as statements,
      (select count(*)::int from s where opening_balance_cents + rows_cents <> closing_balance_cents or period_start > closing_date) as off,
      (select (array_agg(closing_date::text order by closing_date))[1:${sql.raw(String(MAX_WHERE + 1))}] from s
        where opening_balance_cents + rows_cents <> closing_balance_cents or period_start > closing_date) as off_dates,
      (select count(*)::int from s where prev_closing is not null) as follows,
      (select count(*)::int from s where prev_closing is not null and (period_start <> prev_closing + 1 or opening_balance_cents <> prev_balance)) as broken,
      (select (array_agg(closing_date::text order by closing_date))[1:${sql.raw(String(MAX_WHERE + 1))}] from s
        where prev_closing is not null and (period_start <> prev_closing + 1 or opening_balance_cents <> prev_balance)) as broken_dates,
      (select count(*)::int from transactions t where t.household_id = ${householdId}::uuid and t.reconciliation_id is not null) as locked_rows,
      (select count(*)::int from transactions t join reconciliations r on r.id = t.reconciliation_id
        where t.household_id = ${householdId}::uuid and (t.account_id <> r.account_id or t.status = 'pending' or r.household_id <> t.household_id)) as stray,
      (select count(*)::int from reconciliations r join accounts a on a.id = r.account_id
        where r.household_id = ${householdId}::uuid and (a.merged_into_id is not null or a.household_id <> r.household_id)) as bad_accounts
  `);
  return [
    { name: "Locked statements add up: opening + their transactions = closing", checked: r.statements, unit: "statements", failed: r.off, ...places(r.off_dates) },
    { name: "Locked statements follow each other (day after, at the last closing balance)", checked: r.follows, unit: "statements after a first", failed: r.broken, ...places(r.broken_dates) },
    {
      name: "Locked transactions are posted, in their statement's account (not a merged feed)",
      checked: r.locked_rows + r.statements,
      unit: "locked rows and statements",
      failed: r.stray + r.bad_accounts,
      ...places(null),
    },
  ];
}

/** What a person's Statements tab shows: only accounts they can see, each with every statement it has. */
async function statementsSeen(auth: AuthContext): Promise<Check> {
  const t = new Tally("Statements: each account shown is one the person can see, with all its statements", "accounts");
  const page = await getStatementsPageData(auth, "all");
  const visible = new Set((await listAccessibleAccounts(auth, "all")).map((a) => a.id));
  const counts = new Map<string, number>();
  if (page.accounts.length) {
    const rows = await db.execute<{ a: string; n: number }>(sql`
      select account_id::text as a, count(*)::int as n from reconciliations
      where account_id in (${idList(page.accounts.map((a) => a.id))}) group by 1
    `);
    for (const r of rows) counts.set(r.a, r.n);
  }
  for (const a of page.accounts) t.test(visible.has(a.id) && a.statements.length === (counts.get(a.id) ?? 0), "the all scope");
  return t.done();
}

/**
 * AI access: a token reads exactly the accounts its person sees (the access rule written out again in SQL), shared ones
 * only unless it includes their personal accounts, and every transaction it lists is in one of those accounts.
 */
async function aiAccessChecks(auth: AuthContext, today: ISODate, currency: string): Promise<Check[]> {
  const accountsSame = new Tally("AI access: a token reads exactly the accounts its person sees (shared only, unless personal is on)", "accounts");
  const rowsIn = new Tally("AI access: each transaction a token reads is in one of those accounts", "transactions");
  const run = async (name: string, args: Record<string, unknown>, ctx: McpContext) => {
    const tool = MCP_TOOLS.find((t) => t.name === name)!;
    return (await tool.run(tool.input.parse(args) as never, ctx)) as Record<string, unknown>;
  };
  for (const personal of [false, true]) {
    const where = personal ? "with personal accounts" : "shared only";
    const ctx: McpContext = { auth: { ...auth, via: "token", sharedOnly: !personal }, includePersonal: personal, today, currency };
    const allowed = new Set(
      (
        await db.execute<{ id: string }>(sql`
          select a.id::text as id from accounts a join account_members m on m.account_id = a.id and m.user_id = ${auth.user.id}::uuid
          where a.household_id = ${auth.user.householdId}::uuid and (m.access_level = 'owner' or a.visibility = 'shared')
            and not a.is_archived and a.merged_into_id is null and (${personal} or a.visibility = 'shared')
        `)
      ).map((r) => r.id),
    );
    const read = new Set(((await run("list_accounts", {}, ctx)).accounts as { id: string }[]).map((a) => a.id));
    for (const id of new Set([...allowed, ...read])) accountsSame.test(allowed.has(id) && read.has(id), where);
    const rows = (await run("search_transactions", { from: "2000-01-01", limit: 200 }, ctx)).transactions as { id: string }[];
    if (rows.length) {
      const inside = new Set(
        (
          await db.execute<{ id: string; a: string }>(sql`select id::text as id, account_id::text as a from transactions where id in (${idList(rows.map((r) => r.id))})`)
        )
          .filter((r) => allowed.has(r.a))
          .map((r) => r.id),
      );
      for (const r of rows) rowsIn.test(inside.has(r.id), where);
    }
  }
  return [accountsSame.done(), rowsIn.done()];
}

/**
 * Retirement: the accounts a person's plans can start from are their own or shared savings and investments (the access
 * rule written out again in SQL), and each of their plans starts from what those of its accounts hold now.
 */
async function retirementChecks(auth: AuthContext, currency: string): Promise<Check[]> {
  const offered = new Tally("Retirement: the accounts offered are savings the person can see", "accounts");
  const starts = new Tally("Retirement: each plan starts from its accounts' balances now, only those the person sees", "plans");
  const accounts = retirementAccountsOf(await listAccessibleAccounts(auth, "all"), currency).map((a) => ({ id: a.id, balanceCents: a.currentBalanceCents }));
  const classes = sql.join(
    RETIREMENT_ACCOUNT_CLASSES.map((c) => sql`${c}`),
    sql`, `,
  );
  const seen = (ids: SQL) => sql`
    select a.id::text as id, a.current_balance_cents::text as b
    from accounts a join account_members m on m.account_id = a.id and m.user_id = ${auth.user.id}::uuid
    where a.household_id = ${auth.user.householdId}::uuid and a.id in (${ids})
      and (m.access_level = 'owner' or a.visibility = 'shared') and not a.is_archived and a.merged_into_id is null
      and not a.is_hidden and a.account_class::text in (${classes}) and a.currency = ${currency}
  `;
  if (accounts.length) {
    const ok = new Set((await db.execute<{ id: string; b: string }>(seen(idList(accounts.map((a) => a.id))))).map((r) => r.id));
    for (const a of accounts) offered.test(ok.has(a.id), "the all scope");
  }
  const plans = await db.execute<{ plan: RetirementPlan }>(sql`
    select plan from retirement_plans where owner_user_id = ${auth.user.id}::uuid and household_id = ${auth.user.householdId}::uuid
  `);
  for (const { plan } of plans) {
    const rows = plan.accountIds.length ? await db.execute<{ id: string; b: string }>(seen(idList(plan.accountIds))) : [];
    const plain = rows.reduce((n, r) => n + toCents(r.b), 0) + plan.otherCents;
    starts.test(startOf(plan, accounts) === plain, "a saved plan");
  }
  return [offered.done(), starts.done()];
}

/**
 * Target mix, per scope: the plan covers exactly the page's holdings; buying and selling lands every class on its target
 * and the moves add up to zero (to the new money when there is some); new money alone is spent to the cent, never as a
 * sale, never past a class's shortfall; and the amount said to reach the target by buying alone does. Which targets are
 * read is the rule written again in SQL: the family's, and the person's own.
 */
async function targetMixChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const adds = new Tally("Target mix: the moves add up and land on the target; new money is spent exactly", "scopes and plans");
  const whose = new Tally("Target mix: only the family's target and the person's own are read", "scopes");
  const [own] = await db.execute<{ family: number; mine: number }>(sql`
    select count(*) filter (where scope = 'family' and owner_user_id is null)::int as family,
      count(*) filter (where scope = 'personal' and owner_user_id = ${auth.user.id}::uuid)::int as mine
    from investment_targets where household_id = ${auth.user.householdId}::uuid
  `);
  for (const scope of SCOPES) {
    const [page, target] = await Promise.all([getInvestmentsPageData(auth, scope, today), getTargetMix(auth, scope)]);
    whose.test((target.mix ? 1 : 0) === (scope === "family" ? own.family : own.mine) && target.kind === (scope === "family" ? "family" : "personal"), `the ${scope} scope`);
    if (!target.mix) continue;
    const first = planMix(page.byClass, target.mix, 0);
    if (!first) continue;
    const reach = first.toReachCents;
    for (const money of [0, 1_000_000, ...(reach ? [reach] : [])]) {
      const p = planMix(page.byClass, target.mix, money)!;
      const sum = (f: (r: (typeof p.rows)[number]) => number) => p.rows.reduce((n, r) => n + f(r), 0);
      const ok =
        p.totalCents === page.totals.valueCents &&
        sum((r) => r.moveCents) === money &&
        sum((r) => r.targetCents) === p.totalCents + money &&
        p.rows.every((r) => r.valueCents + r.moveCents === r.targetCents) &&
        sum((r) => r.addCents) === money &&
        p.rows.every((r) => r.addCents >= 0 && r.addCents <= Math.max(0, r.moveCents)) &&
        (money !== reach || p.maxDriftAfterBps <= 1);
      adds.test(ok, `the ${scope} scope`);
    }
  }
  return [adds.done(), whose.done()];
}

/**
 * Fund costs: each fund's yearly cost is its holdings' values × their costs, read here straight from the tables (typed on
 * the holding, else Yahoo's for its symbol, else none for what isn't a fund); the parts add up; the drag adds up. And a cost
 * can be typed only on holdings in accounts where the person is an editor or the owner.
 */
async function fundCostChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const adds = new Tally("Fund costs: each fund's yearly cost is its holdings' values × their costs, and the parts add up", "scopes");
  const who = new Tally("Fund costs: a cost can be typed only on holdings in accounts the person can change", "holdings");
  for (const scope of SCOPES) {
    const page = await getInvestmentsPageData(auth, scope, today);
    const positions = page.holdings.flatMap((h) => h.positions.map((p) => ({ ...p, row: h })));
    if (!positions.length) continue;
    const ids = positions.map((p) => p.holdingId);
    const rows = await db.execute<{ id: string; ticker: string | null; security_type: SecurityType; ppm: number | null; level: string | null }>(sql`
      select h.id::text, h.ticker, h.security_type, h.expense_ratio_ppm as ppm, m.access_level::text as level
      from holdings h left join account_members m on m.account_id = h.account_id and m.user_id = ${auth.user.id}::uuid
      where h.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    `);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const symbols = [...new Set(rows.map((r) => quoteSymbol(r.ticker, r.security_type)).filter((t): t is string => !!t))];
    const quotes = symbols.length
      ? await db.execute<{ ticker: string; quote_type: string | null; ppm: unknown }>(sql`
          select ticker, raw->>'quoteType' as quote_type, raw->'expensePpm' as ppm from security_prices
          where ticker in (${sql.join(symbols.map((t) => sql`${t}`), sql`, `)})
        `)
      : [];
    const quoteBy = new Map(quotes.map((q) => [q.ticker, q]));
    let yearly = 0;
    let fundValue = 0;
    let otherValue = 0;
    for (const p of positions) {
      const r = byId.get(p.holdingId);
      if (!r) {
        adds.test(false, `the ${scope} scope`);
        continue;
      }
      const q = quoteBy.get(quoteSymbol(r.ticker, r.security_type) ?? "");
      const fund = isFund(q?.quote_type ?? null, r.security_type);
      const fetched = Number.isInteger(q?.ppm) && (q!.ppm as number) >= 0 && (q!.ppm as number) <= EXPENSE_MAX_PPM ? (q!.ppm as number) : null;
      const ppm = r.ppm ?? (fund ? fetched : 0);
      if (fund || r.ppm !== null) fundValue += p.valueCents;
      else otherValue += p.valueCents;
      if (ppm !== null) yearly += yearlyCostCents(p.valueCents, ppm);
      who.test(p.feeEditable === (r.level === "owner" || r.level === "editor"), `the ${scope} scope`);
    }
    const c = fundCosts(feeHoldingsOf(page.holdings), FEE_GROWTH_DEFAULT_BPS);
    const ok =
      c.yearlyCents === yearly &&
      c.rows.reduce((n, r) => n + r.yearlyCents, 0) === c.yearlyCents &&
      c.fundValueCents === fundValue &&
      c.otherValueCents === otherValue &&
      c.fundValueCents + c.otherValueCents === page.totals.valueCents &&
      c.knownFundValueCents + c.unknownFundValueCents === c.fundValueCents &&
      c.drag.every((d, i) => d.withoutCents - d.withCents === d.takesCents && d.takesCents >= 0 && (i === 0 || d.takesCents >= c.drag[i - 1].takesCents));
    adds.test(ok, `the ${scope} scope`);
  }
  return [adds.done(), who.done()];
}

/**
 * Dividends, per scope: each security's facts against the tables (cash, no ticker, prices that don't cover the year), the
 * payments it counts summed in SQL (the newest ones: its schedule's, else the last 12 months', none older than the
 * look-back), each holding's year = its shares × that in SQL numeric, and the page's totals and yields from those.
 */
async function dividendChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const adds = new Tally("Dividends: each security's year is its shares × the payments it counts, read from the tables, and the parts add up", "scopes");
  const counts = new Tally("Dividends: a year counts a security's newest payments, its schedule's or else the last 12 months'", "securities");
  const yearAgo = shiftMonths(today, -12);
  const lookback = addDays(today, -DIVIDEND_LOOKBACK_DAYS);
  for (const scope of SCOPES) {
    const page = await getInvestmentsPageData(auth, scope, today);
    if (!page.holdings.length) continue;
    const ids = page.holdings.flatMap((h) => h.positions.map((p) => p.holdingId));
    const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
    const rows = await db.execute<{ id: string; ticker: string | null; security_type: SecurityType }>(sql`
      select h.id::text, h.ticker, h.security_type from holdings h where h.id in (${idList})
    `);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const symbols = [...new Set(rows.map((r) => quoteSymbol(r.ticker, r.security_type)).filter((t): t is string => !!t))];
    const textList = sql.join(symbols.map((t) => sql`${t}`), sql`, `);
    const quotes = symbols.length
      ? await db.execute<{ ticker: string; quote_type: string | null; history_start: string | null; first: string | null }>(sql`
          select p.ticker, p.raw->>'quoteType' as quote_type, p.raw->>'historyStart' as history_start,
            (select min(x.date)::text from security_price_history x where x.ticker = p.ticker) as first
          from security_prices p where p.ticker in (${textList})
        `)
      : [];
    const quoteBy = new Map(quotes.map((q) => [q.ticker, q]));
    let ok = true;
    let year = 0;
    let knownValue = 0;
    let cashValue = 0;
    let unknownValue = 0;
    for (const h of page.holdings) {
      const first = byId.get(h.positions[0].holdingId);
      if (!first) {
        ok = false;
        continue;
      }
      const symbol = quoteSymbol(first.ticker, first.security_type);
      const q = symbol ? quoteBy.get(symbol) : undefined;
      const value = h.positions.reduce((n, p) => n + p.valueCents, 0);
      const expected = isCashLike(q?.quote_type ?? null, first.security_type)
        ? "cash"
        : !symbol
          ? "no_ticker"
          : !q?.first || !q.history_start || q.first > addDays(yearAgo, 7) || q.history_start > addDays(yearAgo, 7)
            ? "no_history"
            : "known";
      const facts = h.dividends;
      const got = facts.status === "unknown" ? facts.reason : facts.status;
      if (got !== expected) {
        ok = false;
        continue;
      }
      if (facts.status === "cash") cashValue += value;
      if (facts.status === "unknown") unknownValue += value;
      if (facts.status !== "known") continue;
      knownValue += value;
      const [paid] = await db.execute<{ n: number; total: string; newer: number; in_year: number }>(sql`
        select
          count(*) filter (where ex_date between ${facts.from}::date and ${facts.to}::date)::int as n,
          coalesce(sum(amount) filter (where ex_date between ${facts.from}::date and ${facts.to}::date), 0)::text as total,
          count(*) filter (where ex_date > ${facts.to ?? lookback}::date)::int as newer,
          count(*) filter (where ex_date > ${yearAgo}::date)::int as in_year
        from security_dividends
        where ticker = ${symbol} and amount > 0 and ex_date > ${lookback}::date and ex_date <= ${today}::date
      `);
      const newest = facts.counted === paid.n && paid.newer === 0 && (facts.from === null || facts.from > lookback);
      const rule = facts.perYear !== null ? facts.counted === facts.perYear : facts.counted === paid.in_year;
      counts.test(newest && rule, `the ${scope} scope`);
      if (decimalToScaled(paid.total, 6) !== decimalToScaled(facts.perShare, 6)) ok = false;
      const cents = await db.execute<{ cents: string }>(sql`
        select round(greatest(h.quantity, 0) * ${paid.total}::numeric * 100)::text as cents
        from holdings h where h.id in (${sql.join(h.positions.map((p) => sql`${p.holdingId}::uuid`), sql`, `)})
      `);
      year += cents.reduce((n, c) => n + Number(c.cents), 0);
    }
    const sum = dividendSummary(dividendHoldingsOf(page.holdings), today);
    ok =
      ok &&
      sum.yearCents === year &&
      sum.rows.reduce((n, r) => n + r.yearCents, 0) === sum.yearCents &&
      sum.valueCents === knownValue &&
      sum.cash.valueCents === cashValue &&
      sum.unknown.valueCents === unknownValue &&
      sum.valueCents + sum.cash.valueCents + sum.unknown.valueCents === page.totals.valueCents &&
      sum.none.valueCents + sum.rows.reduce((n, r) => n + r.valueCents, 0) === sum.valueCents &&
      sum.yieldBps === (knownValue > 0 ? percentBps(year, knownValue) : null) &&
      sum.costYearCents <= sum.yearCents;
    adds.test(ok, `the ${scope} scope`);
  }
  return [adds.done(), counts.done()];
}

// ---- Household-wide: splits and transfers ------------------------------------------------------

/** An item's worth on a day, in plain SQL: 0 before it was bought and from its sale; else its last typed value, else its cost. */
const itemWorthSql = (day: SQL) => sql`case when i.bought_on <= ${day} and (i.sold_on is null or ${day} < i.sold_on)
  then coalesce((select (v->>'cents')::bigint from jsonb_array_elements(i."values") v
    where (v->>'on')::date <= ${day} and (v->>'on')::date >= i.bought_on order by (v->>'on')::date desc limit 1), i.cost_cents)
  else 0 end`;

/**
 * Collections: each collection's stored balance, carried forward, is the sum of its items' worth on every day from its first
 * balance to today, and its current balance is today's. Both sides only change on a day something happens (a purchase, a
 * sale, a typed value, a stored balance) or the day after, so those days and the days before them cover every day.
 */
async function collectionBalanceChecks(householdId: string, today: ISODate): Promise<Check[]> {
  const days = new Tally("Collections: each collection's balance is its items' worth on every day from its first, and today", "collection days");
  const rows = await db.execute<{ day: string | null; stored: string | null; items: string; current: string }>(sql`
    with c as (
      select a.id, a.current_balance_cents as cur,
        (select min(s.snapshot_date) from account_balance_snapshots s where s.account_id = a.id) as first
      from accounts a where a.household_id = ${householdId}::uuid and a.metadata->>'collection' = 'true'
    ),
    d as (
      select c.id as account_id, x.day from c
      cross join lateral (
        select c.first as day
        union select ${today}::date
        union select s.snapshot_date from account_balance_snapshots s where s.account_id = c.id
        union select e.day from collection_items i
          cross join lateral (values (i.bought_on), (i.bought_on - 1), (i.sold_on), (i.sold_on - 1)) e(day)
          where i.account_id = c.id and e.day is not null
        union select (v->>'on')::date + k.k from collection_items i
          cross join lateral jsonb_array_elements(i."values") v
          cross join (values (0), (-1)) k(k)
          where i.account_id = c.id
      ) x
      where c.first is not null and x.day between c.first and ${today}::date
    )
    select d.day::text as day, c.cur::text as current,
      (select s.balance_cents from account_balance_snapshots s
        where s.account_id = c.id and s.snapshot_date <= d.day order by s.snapshot_date desc limit 1)::text as stored,
      coalesce((select sum(${itemWorthSql(sql`d.day`)}) from collection_items i where i.account_id = c.id), 0)::text as items
    from c left join d on d.account_id = c.id
  `);
  for (const r of rows) {
    if (!r.day) {
      days.test(false, "a collection with no balance");
      continue;
    }
    days.test(r.stored !== null && toCents(r.stored) === toCents(r.items), `on ${r.day}`);
    if (r.day === today) days.test(toCents(r.current) === toCents(r.items), "the current balance");
  }
  return [days.done()];
}

/**
 * Collections as each person sees them: the collections and photos they reach are the ones the access rule (written here in
 * SQL) gives; each item's worth, cost and gain and each collection's totals match plain SQL; Taxes' collectibles sold are the
 * year's sales, a year or less apart from over a year, for this year and last.
 */
/**
 * Accounts left out of cash flow: the pages mark the same accounts as the rule written in SQL, none of their rows is a
 * line item, waits in Quick review or on Overview's review count, or seeds a recurring suggestion; the review count is
 * every waiting row of the counted accounts.
 */
async function cashFlowChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const marked = new Tally("Cash flow: the pages leave out the accounts the rule does", "scopes and accounts");
  const none = new Tally("Cash flow: left-out accounts reach no total, review queue or suggestion", "scopes and rows");
  const month = today.slice(0, 7);
  for (const scope of SCOPES) {
    const accounts = await listAccessibleAccounts(auth, scope);
    if (!accounts.length) continue;
    const ids = accounts.map((a) => a.id);
    const rule = await db.execute<{ id: string; counts: boolean }>(sql`
      select a.id, ${COUNTS_IN_CASH_FLOW} as counts from accounts a where a.id in (${idList(ids)})`);
    const off = new Set(rule.filter((r) => !r.counts).map((r) => r.id));
    const counted = ids.filter((id) => !off.has(id));

    const page = await getTransactionsPageData(auth, scope, { month });
    for (const a of page.accounts) marked.test(a.countsInCashFlow === !off.has(a.id), `${scope} account`);
    marked.test(page.accounts.length === ids.length, `${scope} accounts listed`);

    const review = await getTransactionsPageData(auth, scope, { month, review: true });
    for (const t of review.transactions) none.test(!off.has(t.accountId), `${scope} quick review`);
    const [waiting] = counted.length
      ? await db.execute<{ n: string }>(sql`
          select count(*)::text as n from transactions t
          where t.account_id in (${idList(counted)}) and t.needs_review and not t.is_excluded`)
      : [{ n: "0" }];
    const overview = await getOverviewData(auth, scope, month, today);
    none.test(overview.review.count === Number(waiting.n), `${scope} review count`);
    none.test(review.transactions.length === Math.min(Number(waiting.n), REVIEW_LIMIT), `${scope} quick review rows`);
    if (off.size && overview.review.items.length) {
      const [onOff] = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from transactions t
        where t.id in (${idList(overview.review.items.map((r) => r.id))}) and t.account_id in (${idList([...off])})`);
      none.test(Number(onOff.n) === 0, `${scope} review items`);
    }

    if (off.size) {
      const [lines] = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from ${lineItemsSql([...off], "1900-01-01", "2999-12-31")} i`);
      none.test(Number(lines.n) === 0, `${scope} line items`);
    }
    const recurring = await getRecurringPageData(auth, scope, month, today);
    for (const p of recurring.suggestions) none.test(!off.has(p.accountId), `${scope} suggestions`);
  }
  return [marked.done(), none.done()];
}

async function collectionChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const privacy = new Tally("Collections: each person sees, and opens the items and photos of, only the collections they can see", "scopes and items");
  const figures = new Tally("Collections: each item's worth, cost and gain, and each collection's totals, are plain SQL's", "collections");
  const taxes = new Tally("Taxes: Collectibles sold are the year's sales, held a year or less apart from over a year", "scopes and years");
  const seen = (scope: Scope, archived: boolean) => db.execute<{ id: string }>(sql`
    select a.id::text from accounts a
    join account_members m on m.account_id = a.id and m.user_id = ${auth.user.id}::uuid
    where a.household_id = ${auth.user.householdId}::uuid and a.metadata->>'collection' = 'true' and a.merged_into_id is null
      and (m.access_level = 'owner' or a.visibility = 'shared')
      and (${archived} or not a.is_archived)
      and (${scope} = 'all' or (${scope} = 'family' and a.visibility = 'shared') or (${scope} = 'personal' and m.access_level = 'owner' and a.visibility = 'personal'))
  `);
  const items = new Map(
    (
      await db.execute<{ id: string; account_id: string; quantity: number; worth: string; cost: string; other: string; basis: string; sold: boolean; gain: string | null; long_term: boolean | null; sold_year: number | null; proceeds: string | null; selling: string | null; alert: { above: number | null; below: number | null; setOn: string } | null }>(sql`
        select i.id::text, i.account_id::text, i.quantity, (${itemWorthSql(sql`${today}::date`)})::text as worth,
          i.cost_cents::text as cost, i.other_costs_cents::text as other,
          (i.cost_cents + i.other_costs_cents)::text as basis, i.sold_on is not null as sold,
          (i.sale_price_cents - i.selling_costs_cents - i.cost_cents - i.other_costs_cents)::text as gain,
          case when i.sold_on is null then null else i.sold_on > (i.bought_on + interval '1 year')::date end as long_term,
          extract(year from i.sold_on)::int as sold_year, i.sale_price_cents::text as proceeds, i.selling_costs_cents::text as selling,
          (select jsonb_build_object('above', a->'above', 'below', a->'below', 'setOn', a->'setOn') from jsonb_array_elements(i.alerts) a
            where a->>'userId' = ${auth.user.id} limit 1) as alert
        from collection_items i where i.household_id = ${auth.user.householdId}::uuid
      `)
    ).map((r) => [r.id, r]),
  );

  const reachable = new Set((await seen("all", true)).map((r) => r.id));
  for (const [id, it] of items) privacy.test(!!(await collectionItemAccess(auth, id)) === reachable.has(it.account_id), "an item's photos");
  const receipts = await db.execute<{ id: string; account_id: string }>(sql`
    select id::text, account_id::text from collection_receipts where household_id = ${auth.user.householdId}::uuid
  `);
  for (const r of receipts) privacy.test(!!(await collectionReceiptAccess(auth, r.id)) === reachable.has(r.account_id), "a cost receipt");
  // The daily routine's alerts: the person's own, on held items of collections they see (not archived), and nothing else.
  const open = new Set((await seen("all", false)).map((r) => r.id));
  const wantAlerts = [...items.values()].filter((r) => r.alert && !r.sold && open.has(r.account_id)).map((r) => r.id).sort();
  const gotAlerts = (await getPriceAlerts(auth)).map((a) => a.itemId).sort();
  privacy.test(JSON.stringify(gotAlerts) === JSON.stringify(wantAlerts), "price alerts");

  for (const scope of SCOPES) {
    const page = await getCollections(auth, scope, today);
    const want = (await seen(scope, false)).map((r) => r.id).sort();
    privacy.test(JSON.stringify(page.map((c) => c.id).sort()) === JSON.stringify(want), `the ${scope} scope`);
    for (const c of page) {
      let ok = true;
      const t = { held: 0, units: 0, value: 0, basis: 0, sold: 0, realized: 0 };
      for (const i of c.items) {
        const r = items.get(i.id);
        if (!r || r.account_id !== c.id) {
          ok = false;
          continue;
        }
        const basis = toCents(r.basis);
        ok &&= i.basis === basis && i.value === toCents(r.worth);
        // Only the viewer's own alert reaches the page.
        const own = r.alert ? { above: r.alert.above ?? null, below: r.alert.below ?? null, setOn: r.alert.setOn } : null;
        if (JSON.stringify(i.myAlert) !== JSON.stringify(own)) privacy.test(false, "an item's alert");
        if (r.sold) {
          ok &&= i.gain === toCents(r.gain!) && i.longTerm === r.long_term;
          t.sold++;
          t.realized += toCents(r.gain!);
        } else {
          ok &&= i.gain === toCents(r.worth) - basis && i.longTerm === null;
          t.held++;
          t.units += r.quantity;
          t.value += toCents(r.worth);
          t.basis += basis;
        }
      }
      ok &&= c.items.length === [...items.values()].filter((r) => r.account_id === c.id).length;
      const p = c.totals;
      ok &&= p.held === t.held && p.units === t.units && p.value === t.value && p.basis === t.basis && p.unrealized === t.value - t.basis;
      ok &&= p.sold === t.sold && p.realized === t.realized && c.balanceCents === t.value;
      figures.test(ok, `the ${scope} scope`);
    }

    const ids = new Set((await seen(scope, true)).map((r) => r.id));
    for (const year of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) - 1]) {
      const sold = await getCollectiblesSold(auth, scope, year);
      const rows = [...items.values()].filter((r) => ids.has(r.account_id) && r.sold_year === year);
      const sum = (long: boolean | null) => {
        const part = rows.filter((r) => long === null || r.long_term === long);
        const add = (f: (r: (typeof rows)[number]) => number) => part.reduce((n, r) => n + f(r), 0);
        return {
          count: part.length,
          proceeds: add((r) => toCents(r.proceeds!)),
          sellingCosts: add((r) => toCents(r.selling!)),
          cost: add((r) => toCents(r.cost)),
          otherCosts: add((r) => toCents(r.other)),
          basis: add((r) => toCents(r.basis)),
          gain: add((r) => toCents(r.gain!)),
        };
      };
      const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
      const order = sold.rows.every((r, k) => k === 0 || !sold.rows[k - 1].longTerm || r.longTerm);
      taxes.test(sold.rows.length === rows.length && order && same(sold.short, sum(false)) && same(sold.long, sum(true)) && same(sold.all, sum(null)), `${scope} ${year}`);
    }
  }
  return [privacy.done(), figures.done(), taxes.done()];
}

/**
 * Collections: an item with cost lines has its other costs (and selling costs) equal to their sum, selling lines only on
 * sold items; every recorded market worth is the price of one × the quantity it was counted for, and that price of one is
 * the stored price of its day (a metal's × its fine weight, half up).
 */
async function collectionPriceChecks(householdId: string): Promise<Check[]> {
  const [lines] = await db.execute<{ items: number; off: number }>(sql`
    with l as (
      select item_id, kind, sum(cents) as total from collection_costs where household_id = ${householdId}::uuid group by item_id, kind
    )
    select count(distinct l.item_id)::int as items,
      count(*) filter (where (l.kind = 'other' and l.total <> i.other_costs_cents)
        or (l.kind = 'selling' and (i.sold_on is null or l.total is distinct from i.selling_costs_cents)))::int as off
    from l join collection_items i on i.id = l.item_id
  `);
  const [worth] = await db.execute<{ entries: number; off: number }>(sql`
    with e as (
      select (v->>'cents')::bigint as cents, (v->'market'->>'per')::bigint as per, (v->'market'->>'qty')::bigint as qty,
        (v->'market'->>'day')::date as day, v->'market'->>'key' as key, (v->'market'->>'fine')::numeric as fine
      from collection_items i cross join lateral jsonb_array_elements(i."values") v
      where i.household_id = ${householdId}::uuid and v ? 'market'
    )
    select count(*)::int as entries,
      count(*) filter (where e.per * e.qty <> e.cents or p.usd_cents is null
        or e.per <> case when split_part(e.key, '|', 1) = 'metal' then round(p.usd_cents::numeric * e.fine / 1000000) else p.usd_cents end)::int as off
    from e left join collectible_prices p
      on p.source = split_part(e.key, '|', 1) and p.card_id = split_part(e.key, '|', 2) and p.variant = split_part(e.key, '|', 3) and p.day = e.day
  `);
  return [
    { name: "Collections: cost lines add up to their items' other and selling costs", checked: lines.items, unit: "items with cost lines", failed: lines.off, ...places(null) },
    { name: "Collections: each market worth is a stored price of its day × its quantity", checked: worth.entries, unit: "market worths", failed: worth.off, ...places(null) },
  ];
}

async function splitChecks(householdId: string): Promise<Check[]> {
  const [r] = await db.execute<{ split: number; parts: number; off: number; bad: number; leftover: number; off_dates: string[] | null }>(sql`
    with p as (
      select s.transaction_id, count(*) as n, sum(s.amount_cents) as total,
        count(*) filter (where s.amount_cents = 0 or sign(s.amount_cents) <> sign(t.amount_cents)) as bad
      from transaction_splits s join transactions t on t.id = s.transaction_id
      where t.household_id = ${householdId}::uuid
      group by s.transaction_id
    )
    select
      count(*) filter (where t.is_split)::int as split,
      coalesce(sum(p.n) filter (where t.is_split), 0)::int as parts,
      count(*) filter (where t.is_split and (p.n is null or p.n < 2 or p.total <> t.amount_cents))::int as off,
      coalesce(sum(p.bad) filter (where t.is_split), 0)::int as bad,
      count(*) filter (where not t.is_split and p.n is not null)::int as leftover,
      (array_agg(distinct t.date::text) filter (where t.is_split and (p.n is null or p.n < 2 or p.total <> t.amount_cents)))[1:${sql.raw(String(MAX_WHERE + 1))}] as off_dates
    from transactions t left join p on p.transaction_id = t.id
    where t.household_id = ${householdId}::uuid
  `);
  return [
    { name: "Split parts add up to their charge", checked: r.split, unit: "split charges", failed: r.off, ...places(r.off_dates) },
    { name: "Split parts are non-zero, same sign as the charge", checked: r.parts, unit: "parts", failed: r.bad, ...places(null) },
    { name: "Unsplit charges have no parts left over", checked: r.split + r.leftover, unit: "charges with parts", failed: r.leftover, ...places(null) },
  ];
}

async function transferChecks(householdId: string): Promise<Check[]> {
  const [r] = await db.execute<{ linked: number; broken: number; uneven: number; same_account: number; unmarked: number; uneven_dates: string[] | null }>(sql`
    select
      count(*)::int as linked,
      count(*) filter (where p.id is null or p.transfer_pair_id is distinct from t.id or p.household_id <> t.household_id)::int as broken,
      count(*) filter (where p.transfer_pair_id = t.id and t.amount_cents + p.amount_cents <> 0)::int as uneven,
      count(*) filter (where p.account_id = t.account_id)::int as same_account,
      count(*) filter (where not t.is_transfer)::int as unmarked,
      (array_agg(distinct t.date::text) filter (where p.transfer_pair_id = t.id and t.amount_cents + p.amount_cents <> 0))[1:${sql.raw(String(MAX_WHERE + 1))}] as uneven_dates
    from transactions t left join transactions p on p.id = t.transfer_pair_id
    where t.household_id = ${householdId}::uuid and t.transfer_pair_id is not null
  `);
  // Every linked row is counted; a sound pair is two rows.
  return [
    { name: "Linked transfers point at each other", checked: r.linked, unit: "linked rows", failed: r.broken, ...places(null) },
    { name: "Linked transfers cancel out", checked: r.linked, unit: "linked rows", failed: r.uneven, ...places(r.uneven_dates) },
    { name: "Linked transfers join two accounts and count as transfers", checked: r.linked, unit: "linked rows", failed: r.same_account + r.unmarked, ...places(null) },
  ];
}

// ---- Per person: the pages against plain SQL ---------------------------------------------------

/**
 * Written apart from `cashFlowAccountSql`: does the account aliased `a` count in cash flow? Its owner's choice when
 * there is one, else every class but investment and retirement; never in another currency than the household's.
 */
const COUNTS_IN_CASH_FLOW = sql`(case when a.currency <> (select base_currency from households where id = a.household_id) then false
  when a.count_in_cash_flow is not null then a.count_in_cash_flow else a.account_class::text not in ('investment', 'retirement') end)`;

interface MonthFigures {
  income: Cents;
  expense: Cents;
  savings: Cents;
}
interface PlainMonth extends MonthFigures {
  /** Net per category (categorized lines only). */
  byCategory: Map<string, Cents>;
  uncategorizedIn: Cents;
  uncategorizedOut: Cents;
}

/**
 * Plain SQL, written apart from `lineItemsSql`: every transaction of these accounts in the range that
 * isn't a transfer or excluded, a split one as its parts, its category's group kind read straight from
 * the tables, on accounts that count in cash flow. Income = income categories + uncategorized money in; spending =
 * fixed and variable categories + uncategorized money out; savings = what savings categories took.
 */
async function plainMonths(ids: string[], from: ISODate, to: ISODate): Promise<Map<ISOMonth, PlainMonth>> {
  const out = new Map<ISOMonth, PlainMonth>();
  if (!ids.length) return out;
  const rows = await db.execute<{ month: string; category_id: string | null; kind: string | null; net: string; money_in: string; money_out: string }>(sql`
    with items as (
      select t.date,
        case when t.is_split then s.category_id else t.category_id end as category_id,
        case when t.is_split then s.amount_cents else t.amount_cents end as amount
      from transactions t
      join accounts a on a.id = t.account_id
      left join transaction_splits s on t.is_split and s.transaction_id = t.id
      where t.account_id in (${idList(ids)}) and t.date >= ${from}::date and t.date <= ${to}::date
        and t.is_transfer = false and t.is_excluded = false and ${COUNTS_IN_CASH_FLOW}
    )
    select to_char(i.date, 'YYYY-MM') as month, i.category_id, g.kind::text as kind,
      sum(i.amount)::text as net,
      sum(greatest(i.amount, 0))::text as money_in,
      sum(least(i.amount, 0))::text as money_out
    from items i
    left join categories c on c.id = i.category_id
    left join category_groups g on g.id = c.group_id
    where i.amount is not null
    group by 1, 2, 3
  `);
  for (const r of rows) {
    const m = out.get(r.month) ?? { income: 0, expense: 0, savings: 0, byCategory: new Map(), uncategorizedIn: 0, uncategorizedOut: 0 };
    const net = toCents(r.net);
    const moneyIn = toCents(r.money_in);
    const moneyOut = toCents(r.money_out);
    if (r.category_id === null || r.kind === null) {
      m.income += moneyIn;
      m.expense -= moneyOut;
    } else if (r.kind === "income") m.income += net;
    else if (r.kind === "savings") m.savings -= net;
    else m.expense -= net;
    if (r.category_id === null) {
      m.uncategorizedIn += moneyIn;
      m.uncategorizedOut -= moneyOut;
    } else m.byCategory.set(r.category_id, (m.byCategory.get(r.category_id) ?? 0) + net);
    out.set(r.month, m);
  }
  return out;
}

const ZERO: MonthFigures = { income: 0, expense: 0, savings: 0 };
const sameFigures = (a: MonthFigures, b: MonthFigures) => a.income === b.income && a.expense === b.expense && a.savings === b.savings;
const fromTotals = (t: { incomeCents: Cents; expenseCents: Cents; savingsCents: Cents }): MonthFigures => ({
  income: t.incomeCents,
  expense: t.expenseCents,
  savings: t.savingsCents,
});

async function personChecks(auth: AuthContext, today: ISODate): Promise<Check[]> {
  const month = today.slice(0, 7);
  const first = addMonths(month, -23);
  const overviewSql = new Tally("Overview cash flow = plain SQL", "months");
  const reportSql = new Tally("Reports cash flow = plain SQL", "months");
  const budgetSql = new Tally("Budget activity = plain SQL", "categories and months");
  const average = new Tally("Budget: the 3-month average is its three full months' in plain SQL", "categories and months");
  const spentSame = new Tally("Merchants' total and Overview's donut = Cash flow's expenses", "months and periods");
  const splitCard = new Tally("Household split: what's left = everything in and out of the shared accounts, moves between them aside", "months");
  const worth = new Tally("Net worth = sum of balances, and the chart ends there", "figures");
  const scopesAdd = new Tally("All = Family + Personal", "months and figures");
  const growth = new Tally("Investments: start + added + growth = end", "accounts and periods");
  const compareSame = new Tally("Market comparison: the same money as Performance, and Performance unchanged", "periods and funds");
  const beforeTracking = new Tally("Investments: periods that begin before tracking began give the same figures", "periods");
  const yearMonths = new Tally("Budget year = its twelve months", "categories and months");
  const flowSame = new Tally("Reports Flow = Cash flow and Categories", "months and periods");
  const customSame = new Tally("Custom report with no filters = Categories", "views, groupings and rows");
  const feesSame = new Tally("Reports Fees = every row read without the shortcut, and its parts add up", "scopes and figures");
  const refundsOnce = new Tally("Forecast refunds: only when asked, once, never with a deposit here", "accounts and refunds");
  const cardsAdd = new Tally("Cards: totals = their cards, cash left = cash − owed", "cards and figures");

  const reportBy = new Map<Scope, Map<ISOMonth, MonthFigures>>();
  const worthBy = new Map<Scope, Cents>();
  for (const scope of SCOPES) {
    const accounts = await listAccessibleAccounts(auth, scope);
    const ids = accounts.map((a) => a.id);
    const plain = await plainMonths(ids, monthStart(first), monthEnd(month));
    const plainOf = (m: ISOMonth): MonthFigures => plain.get(m) ?? ZERO;

    const overview = await getOverviewData(auth, scope, month, today);
    for (const row of overview.cashFlow) overviewSql.test(sameFigures(fromTotals(row), plainOf(row.month)), `${scope} ${row.month}`);

    const { report } = await getCashFlowReport(auth, scope, { period: "24m", month, today });
    const byMonth = new Map<ISOMonth, MonthFigures>();
    for (const row of report.rows) {
      byMonth.set(row.month, fromTotals(row));
      reportSql.test(sameFigures(fromTotals(row), plainOf(row.month)), `${scope} ${row.month}`);
    }
    reportBy.set(scope, byMonth);

    // Reports → Flow: the Sankey holds the Cash flow figures and both sides are equal; the treemap is Categories.
    const flowMonths = report.rows.slice(-12).map((row) => ({ period: "month" as const, month: row.month, cash: fromTotals(row) }));
    const twelve = await getCashFlowReport(auth, scope, { period: "12m", month, today });
    const runs = [...flowMonths, { period: "12m" as const, month, cash: fromTotals(twelve.report.total) }];
    for (const run of runs) {
      const { flow, spending } = await getFlowReport(auth, scope, { period: run.period, month: run.month, today });
      const where = `${scope} ${run.period === "month" ? run.month : run.period}`;
      flowSame.test(sameFigures({ income: flow.incomeCents, expense: flow.expenseCents, savings: flow.savingsCents }, run.cash), where);
      const side = (nodes: { cents: Cents }[]) => nodes.reduce((n, x) => n + x.cents, 0);
      flowSame.test(side(flow.sources) === flow.total && side(flow.targets) === flow.total, `${where} sides`);
      flowSame.test(spending.total === flow.expenseCents, `${where} treemap`);
      flowSame.test(spending.total === spending.groups.reduce((n, g) => n + g.rows.reduce((m, r) => m + r.total, 0), 0), `${where} tiles`);
    }
    const categories = await getCategoryReport(auth, scope, { period: "12m", month, today, view: "spending" });
    const flow12 = await getFlowReport(auth, scope, { period: "12m", month, today });
    flowSame.test(categories.matrix.total === flow12.spending.total, `${scope} 12m Categories`);

    // Reports → Custom with no filters: by category and by group, the Categories rows and total exactly.
    for (const view of ["spending", "income", "savings"] as const) {
      const cat = (await getCategoryReport(auth, scope, { period: "12m", month, today, view })).matrix;
      const want = (pairs: [string, Cents][]) => new Map(pairs.filter(([, v]) => v !== 0));
      const same = (a: Map<string, Cents>, b: Map<string, Cents>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
      for (const groupBy of ["category", "group"] as const) {
        const { report } = await getCustomReport(auth, scope, { ...DEFAULT_CUSTOM, view, groupBy }, { month, today });
        const expected =
          groupBy === "category"
            ? want(cat.groups.flatMap((g) => g.rows.map((r): [string, Cents] => [r.key, r.total])))
            : want(cat.groups.map((g): [string, Cents] => [`group:${g.key}`, g.total]));
        customSame.test(report.total === cat.total, `${scope} ${view} ${groupBy} total`);
        customSame.test(same(want(report.rows.map((r): [string, Cents] => [r.key, r.total])), expected), `${scope} ${view} ${groupBy} rows`);
      }
    }

    for (let i = 0; i < BUDGET_MONTHS; i++) {
      const m = addMonths(month, -i);
      const budget = await getBudgetMonth(auth, scope, m, today);
      const p = plain.get(m);
      for (const row of budget.groups.flatMap((g) => g.rows)) {
        budgetSql.test(row.activity === (p?.byCategory.get(row.categoryId) ?? 0), `${scope} ${m}`);
      }
      budgetSql.test(budget.unbudgeted.uncategorizedOutflow === (p?.uncategorizedOut ?? 0), `${scope} ${m} uncategorized`);
      budgetSql.test(budget.unbudgeted.uncategorizedInflow === (p?.uncategorizedIn ?? 0), `${scope} ${m} uncategorized`);
    }

    // The average each target is filled from, this month's and next month's (which starts from the same three full months).
    const [{ since }] = await (ids.length
      ? db.execute<{ since: string | null }>(sql`
          select min(t.date)::text as since from transactions t join accounts a on a.id = t.account_id where a.id in (${idList(ids)}) and ${COUNTS_IN_CASH_FLOW}`)
      : Promise.resolve([{ since: null }]));
    const three = [1, 2, 3].map((n) => addMonths(month, -n)).filter((m) => since && m >= since.slice(0, 7));
    if (three.length > 1 && three.at(-1) === since!.slice(0, 7) && Number(since!.slice(8, 10)) > 7) three.pop();
    for (const m of [month, addMonths(month, 1)]) {
      for (const row of (await getBudgetMonth(auth, scope, m, today)).groups.flatMap((g) => g.rows)) {
        const net = three.reduce((n, x) => n + (plain.get(x)?.byCategory.get(row.categoryId) ?? 0), 0);
        const used = Math.max(0, row.kind === "income" ? net : -net);
        average.test(row.avg3 === (three.length ? Math.floor((2 * used + 100 * three.length) / (200 * three.length)) * 100 : 0), `${scope} ${m}`);
      }
    }

    const spent = overview.cashFlow.at(-1);
    spentSame.test(spent?.month === month && overview.spending.total === fromTotals(spent).expense, `${scope} ${month}`);
    for (const period of ["month", "12m"] as const) {
      const cash = fromTotals((await getCashFlowReport(auth, scope, { period, month, today })).report.total);
      spentSame.test((await getMerchantReport(auth, scope, { period, month, today })).totalCents === cash.expense, `${scope} ${period} merchants`);
    }

    // Budget → Year: every cell is that month's Budget page, and year to date adds the months up to this one.
    const year = await getBudgetYear(auth, scope, month);
    const yearRows = new Map(year.groups.flatMap((g) => g.rows).map((r) => [r.categoryId, r]));
    for (const [i, m] of year.months.entries()) {
      const b = await getBudgetMonth(auth, scope, m, today);
      const monthRows = new Map(b.groups.flatMap((g) => g.rows).map((r) => [r.categoryId, r]));
      for (const r of monthRows.values()) {
        const c = yearRows.get(r.categoryId)?.cells[i];
        yearMonths.test(!!c && c.budgeted === r.budgeted && c.used === r.used, `${scope} ${m}`);
      }
      for (const r of yearRows.values()) {
        if (monthRows.has(r.categoryId)) continue;
        yearMonths.test(r.cells[i].budgeted === 0 && r.cells[i].used === 0, `${scope} ${m}`);
      }
      const t = b.totals;
      yearMonths.test(
        year.income.cells[i].budgeted === t.incomeBudgeted &&
          year.income.cells[i].used === t.incomeReceived &&
          year.expense.cells[i].budgeted === t.expenseBudgeted &&
          year.expense.cells[i].used === t.expenseSpent,
        `${scope} ${m} totals`,
      );
      yearMonths.test(
        year.outsideSpending.cells[i] === b.unbudgeted.uncategorizedOutflow + b.unbudgeted.outOfScopeOutflow &&
          year.uncategorizedIncome.cells[i] === b.unbudgeted.uncategorizedInflow,
        `${scope} ${m} outside the budget`,
      );
    }
    const upTo = year.months.filter((m) => m <= month).length;
    for (const line of [...yearRows.values(), year.income, year.expense]) {
      const part = line.cells.slice(0, upTo);
      yearMonths.test(
        line.ytd.budgeted === part.reduce((n, c) => n + c.budgeted, 0) && line.ytd.used === part.reduce((n, c) => n + c.used, 0),
        `${scope} year to date`,
      );
    }

    const [{ total }] = await (ids.length
      ? db.execute<{ total: string }>(sql`
          select coalesce(sum(current_balance_cents), 0)::text as total from accounts
          where id in (${idList(ids)}) and include_in_net_worth and currency = (select base_currency from households h where h.id = household_id)`)
      : Promise.resolve([{ total: "0" }]));
    const nw = overview.netWorth;
    worth.test(nw.current === toCents(total), `${scope} net worth`);
    worth.test(nw.assets + nw.liabilities === nw.current, `${scope} assets + debts`);
    const last = nw.series.at(-1);
    if (last) worth.test(last.date === today && last.netWorth === nw.current, `${scope} chart`);
    worthBy.set(scope, nw.current);
  }

  // The split card: transfers count only when their other side is outside the shared accounts.
  for (let i = 0; i < BUDGET_MONTHS; i++) {
    const m = addMonths(month, -i);
    const card = await getHouseholdSplitSummary(auth, m, null);
    const [{ left }] = await db.execute<{ left: string }>(sql`
      with shared as (
        select a.id from accounts a join account_members am on am.account_id = a.id and am.user_id = ${auth.user.id}::uuid
        where a.household_id = ${auth.user.householdId}::uuid and a.visibility = 'shared' and a.merged_into_id is null and not a.is_archived and ${COUNTS_IN_CASH_FLOW}
      )
      select coalesce(sum(t.amount_cents) filter (where not t.is_transfer or (t.amount_cents > 0 and (p.id is null or p.account_id not in (select id from shared)))), 0)::text as left
      from transactions t left join transactions p on p.id = t.transfer_pair_id
      where t.account_id in (select id from shared) and not t.is_excluded and t.date between ${monthStart(m)}::date and ${monthEnd(m)}::date`);
    splitCard.test(card.netSharedCents === toCents(left), m);
  }

  const months = new Set(SCOPES.flatMap((s) => [...reportBy.get(s)!.keys()]));
  for (const m of [...months].sort()) {
    const [all, family, personal] = SCOPES.map((s) => reportBy.get(s)!.get(m) ?? ZERO);
    const sum = { income: family.income + personal.income, expense: family.expense + personal.expense, savings: family.savings + personal.savings };
    scopesAdd.test(sameFigures(all, sum), m);
  }
  scopesAdd.test(worthBy.get("all") === worthBy.get("family")! + worthBy.get("personal")!, "net worth");

  // Periods that begin on or before the first tracked day hold the same money over the same days: every figure,
  // each account's and the comparison's included, must agree (a return must not depend on how early the period began).
  type Seen = { period: string; perf: Awaited<ReturnType<typeof getPerformanceData>>; vs: Awaited<ReturnType<typeof getPerformanceData>> | null };
  const early: Seen[] = [];
  for (const period of PERFORMANCE_PERIODS) {
    const perf = await getPerformanceData(auth, "all", period, today);
    const seen: Seen = { period, perf, vs: null };
    if (perf.trackedFrom && perf.from <= perf.trackedFrom) early.push(seen);
    const s = perf.summary;
    growth.test(s.startCents + s.openedCents + s.addedCents + s.growthCents === s.endCents, `${period} total`);
    for (const a of perf.accounts) {
      growth.test(a.startCents + a.openedCents + a.addedCents + a.growthCents === a.endCents, `${period} ${a.trackedFrom ?? "untracked"}`);
    }
    const sum = (k: "startCents" | "openedCents" | "addedCents" | "growthCents" | "endCents") => perf.accounts.reduce((t, a) => t + a[k], 0);
    const parts = (["startCents", "openedCents", "addedCents", "growthCents", "endCents"] as const).every((k) => sum(k) === s[k]);
    growth.test(parts, `${period} total = its accounts`);
    if (perf.trackedFrom) {
      const end = perf.series.at(-1);
      growth.test(end?.date === perf.to && end.valueCents === s.endCents, `${period} chart ends at the end value`);
    }

    // Each comparison fund: Performance's own figures don't move, and the comparison puts in exactly the money
    // Performance counts as in (start + opened + added) and ends at its value, when the fund has today's close.
    for (const id of BENCHMARK_IDS) {
      const vs = await getPerformanceData(auth, "all", period, today, id);
      if (id === BENCHMARK_IDS[0]) seen.vs = vs;
      const same = (["startCents", "openedCents", "addedCents", "growthCents", "endCents"] as const).every((k) => vs.summary[k] === s[k]);
      compareSame.test(same && vs.summary.returnBps === s.returnBps && vs.series.length === perf.series.length, `${period} ${id} unchanged`);
      const b = vs.benchmark;
      if (!perf.trackedFrom) {
        compareSame.test(b === null, `${period} ${id} nothing tracked`);
        continue;
      }
      if (!b || b.status !== "ok" || b.asOf !== vs.to) continue;
      compareSame.test(b.investedCents === s.startCents + s.openedCents + s.addedCents, `${period} ${id} money in`);
      compareSame.test(b.yoursCents === s.endCents, `${period} ${id} yours`);
      compareSame.test(vs.series.at(-1)?.benchmarkCents === b.benchmarkCents, `${period} ${id} chart ends there`);
    }
  }

  const figures = (s: Seen) =>
    JSON.stringify({
      summary: { ...s.perf.summary, startCents: s.perf.summary.startCents + s.perf.summary.openedCents, openedCents: 0 },
      accounts: s.perf.accounts.map((a) => [a.id, a.startCents + a.openedCents, a.addedCents, a.growthCents, a.endCents, a.returnBps]),
      vs: s.vs?.benchmark ?? null,
    });
  for (const s of early.slice(1)) beforeTracking.test(figures(s) === figures(early[0]), `${s.period} = ${early[0].period}`);

  // Fees: the report's rows = every row of these accounts that reads as a fee (no SQL shortcut), and its parts add up.
  const feeBy = new Map<Scope, number>();
  for (const scope of SCOPES) {
    const report = await getFeeReport(auth, scope, { period: "12m", month, today });
    const accounts = await listAccessibleAccounts(auth, scope);
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const rows = accounts.length
      ? await db.execute<{ id: string; account_id: string; payee: string; raw_description: string; amount_cents: string; provider_category: string | null; tags: string[] | null }>(sql`
          select t.id, t.account_id, t.payee, t.raw_description, t.amount_cents::text as amount_cents, t.provider_category, t.tags
          from transactions t join accounts a on a.id = t.account_id
          where t.account_id in (${idList(accounts.map((a) => a.id))})
            and t.date >= ${report.range.from}::date and t.date <= ${report.range.to}::date
            and t.is_transfer = false and t.is_excluded = false and t.amount_cents <> 0 and ${COUNTS_IN_CASH_FLOW}`)
      : [];
    const plain = new Map<string, { cost: number; home: boolean }>();
    for (const r of rows) {
      const a = byId.get(r.account_id)!;
      const amountCents = toCents(r.amount_cents);
      const m = detectFee({
        description: r.raw_description,
        payee: r.payee,
        amountCents,
        accountClass: a.accountClass,
        homeLoan: isHomeLoan(a),
        providerCategory: r.provider_category,
        tags: r.tags ?? [],
      });
      if (m) plain.set(r.id, { cost: feeCost(amountCents), home: m.homeLoan });
    }
    const listed = new Set(report.items.map((i) => i.transactionId));
    feesSame.test(listed.size === plain.size && [...plain.keys()].every((id) => listed.has(id)), `${scope} rows`);
    const s = report.summary;
    const plainTotal = [...plain.values()].filter((p) => !p.home).reduce((n, p) => n + p.cost, 0);
    const plainHome = [...plain.values()].filter((p) => p.home).reduce((n, p) => n + p.cost, 0);
    feesSame.test(s.totalCents === plainTotal && s.homeLoan.costCents === plainHome, `${scope} total`);
    feesSame.test(s.byKind.reduce((n, k) => n + k.costCents, 0) === s.totalCents, `${scope} kinds`);
    feesSame.test(s.byMonth.reduce((n, c) => n + c, 0) === s.totalCents, `${scope} months`);
    feesSame.test(s.byAccount.reduce((n, c) => n + c.costCents, 0) === s.totalCents, `${scope} accounts`);
    feeBy.set(scope, s.totalCents + s.homeLoan.costCents);
  }
  feesSame.test(feeBy.get("all") === feeBy.get("family")! + feeBy.get("personal")!, "All = Family + Personal");

  // Refunds in the forecast: none unless asked for; asked for, each open one with no deposit here once, nothing else moved.
  const horizon = 90;
  const [off, on, refunds] = await Promise.all([
    getForecast(auth, "all", today, horizon, {}),
    getForecast(auth, "all", today, horizon, { refunds: true }),
    getRefunds(auth, "all", today),
  ]);
  const claimed = new Set(
    (
      await db.execute<{ id: string }>(sql`
        select received_transaction_id::text as id from expected_refunds
        where household_id = ${auth.user.householdId}::uuid and received_transaction_id is not null`)
    ).map((r) => r.id),
  );
  for (const r of refunds.open) refundsOnce.test(r.suggestions.every((g) => !claimed.has(g.transactionId)), "a suggested deposit already settles one");
  const end = addDays(today, horizon);
  for (const a of on.accounts) {
    const before = off.accounts.find((x) => x.id === a.id);
    const items = a.projection.items.filter((i) => i.kind === "refund");
    const expected = refunds.open.filter(
      (r) => r.charge.accountId === a.id && refundForecastDate({ expectedBy: r.expectedBy, hasDeposit: r.suggestions.length > 0 }, today, end),
    );
    const sum = items.reduce((n, i) => n + i.amountCents, 0);
    refundsOnce.test(!!before && !before.projection.items.some((i) => i.kind === "refund"), "off: none");
    refundsOnce.test(items.length === expected.length && sum === expected.reduce((n, r) => n + r.amountCents, 0), "on: each once");
    if (before) refundsOnce.test(a.projection.endCents - before.projection.endCents === sum && a.projection.inCents - before.projection.inCents === sum, "on: nothing else moves");
  }

  // Cards: each card's figures from its own balance; the totals and the cash buffer from them.
  for (const scope of SCOPES) {
    const household = await db.select({ currency: households.baseCurrency }).from(households).where(eq(households.id, auth.user.householdId));
    const cards = await getCardsPageData(auth, scope, today, household[0].currency);
    const ids = cards.cards.map((c) => c.id);
    const balances = new Map(
      (ids.length
        ? await db.execute<{ id: string; b: string }>(sql`select id::text, current_balance_cents::text as b from accounts where id in (${idList(ids)})`)
        : []
      ).map((r) => [r.id, toCents(r.b)]),
    );
    for (const c of cards.cards) cardsAdd.test(c.owedCents === owedOn(balances.get(c.id) ?? 0), `${scope} card owed`);
    const counted = cards.cards.filter((c) => c.currency === cards.currency);
    const t = cardTotals(counted);
    cardsAdd.test(t.owedCents === cards.totals.owedCents && t.limitCents === cards.totals.limitCents && t.useBps === cards.totals.useBps, `${scope} totals`);
    cardsAdd.test(cards.cash.leftCents === cards.cash.cashCents - cards.cash.owedCents && cards.cash.owedCents === cards.totals.owedCents, `${scope} cash left`);
  }

  return [overviewSql, reportSql, budgetSql, average, splitCard, spentSame, yearMonths, flowSame, customSame, feesSame, refundsOnce, cardsAdd, worth, scopesAdd, growth, beforeTracking, compareSame].map((t) => t.done());
}

/**
 * A retirement plan's history from its statements: every day of each import that isn't undone keeps the balance it
 * wrote, or one a person put over it (typed, or a balance file's), and that day's holdings add up to it (a statement's day to its
 * own balance).
 */
async function planHistoryChecks(householdId: string): Promise<Check[]> {
  const [r] = await db.execute<{ imports: number; days: number; missing: number; off: number; off_dates: string[] | null }>(sql`
    with b as (
      select account_id, (details->'plan'->>'from')::date as f, (details->'plan'->>'to')::date as t
      from import_batches
      where household_id = ${householdId}::uuid and kind = 'plan' and undone_at is null
        and details->'plan'->>'from' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and details->'plan'->>'to' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    ), d as (
      select b.account_id, g::date as day from b cross join lateral generate_series(b.f, b.t, interval '1 day') g
    ), v as (
      select d.day, s.source, s.balance_cents,
        (select sum(h.market_value_cents) from holding_snapshots h where h.account_id = d.account_id and h.snapshot_date = d.day) as held
      from d left join account_balance_snapshots s on s.account_id = d.account_id and s.snapshot_date = d.day
    )
    select (select count(*) from b)::int as imports, count(*)::int as days,
      count(*) filter (where source is null or source not in ('priced', 'statement', 'import', 'manual'))::int as missing,
      count(*) filter (where source in ('priced', 'statement') and coalesce(held, 0) <> balance_cents)::int as off,
      (array_agg(distinct day::text) filter (where source in ('priced', 'statement') and coalesce(held, 0) <> balance_cents))[1:${sql.raw(String(MAX_WHERE + 1))}] as off_dates
    from v
  `);
  return [
    {
      name: "Plan history: every day of a plan import keeps its balance",
      checked: r.days,
      unit: `days in ${r.imports} import${r.imports === 1 ? "" : "s"}`,
      failed: r.missing,
      ...places(null),
    },
    { name: "Plan history: each day's holdings add up to its balance", checked: r.days - r.missing, unit: "days", failed: r.off, ...places(r.off_dates) },
  ];
}

/** Every household (or `only` one), its splits and transfers, then each active person's pages. Changes nothing. */
export async function runBooksCheck(only?: string): Promise<HouseholdReport[]> {
  const out: HouseholdReport[] = [];
  for (const h of await db.select().from(households).where(only ? eq(households.id, only) : undefined).orderBy(asc(households.createdAt))) {
    const today = todayISO(h.timezone);
    const people: PersonReport[] = [];
    const members = await db.select().from(users).where(eq(users.householdId, h.id)).orderBy(asc(users.createdAt));
    /** Each card's figures as each person sees them. */
    const seen = new Map<string, string[]>();
    for (const u of members.filter((m) => m.isActive)) {
      const auth = systemAuthFor({
        id: u.id,
        householdId: u.householdId,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        avatarColor: u.avatarColor,
        totpEnabled: u.totpEnabled,
      });
      people.push({
        name: u.displayName,
        role: u.role,
        checks: [...(await personChecks(auth, today)), await statementsSeen(auth), ...(await retirementChecks(auth, h.baseCurrency)), ...(await targetMixChecks(auth, today)), ...(await fundCostChecks(auth, today)), ...(await dividendChecks(auth, today)), ...(await aiAccessChecks(auth, today, h.baseCurrency)), ...(await collectionChecks(auth, today)), ...(await cashFlowChecks(auth, today))],
      });
      for (const c of (await getCardsPageData(auth, "all", today, h.baseCurrency)).cards) {
        const key = [c.owedCents, c.limitCents, c.useBps, c.closing?.day ?? null, c.closing?.next ?? null].join("|");
        seen.set(c.id, [...(seen.get(c.id) ?? []), key]);
      }
    }
    const shared = [...seen.values()].filter((keys) => keys.length > 1);
    const differ = shared.filter((keys) => new Set(keys).size > 1).length;
    const cardsSame: Check = {
      name: "Cards: a card two people see shows them the same use and closing",
      checked: shared.length,
      unit: "shared cards",
      failed: differ,
      where: differ ? [`${differ} card${differ === 1 ? "" : "s"}`] : [],
      more: false,
    };
    out.push({
      name: h.name,
      today,
      checks: [
        ...(await splitChecks(h.id)),
        ...(await transferChecks(h.id)),
        ...(await refundChecks(h.id)),
        ...(await statementChecks(h.id)),
        ...(await collectionBalanceChecks(h.id, today)),
        ...(await collectionPriceChecks(h.id)),
        ...(await planHistoryChecks(h.id)),
        cardsSame,
      ],
      people,
    });
  }
  return out;
}
