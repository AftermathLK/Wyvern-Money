import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import type { AccountClass, AccessLevel, ConnectionStatus } from "@/lib/db/schema";
import type { ProviderId } from "@/lib/db/schema/enums";
import { addMonths, isISODate, type ISODate, type ISOMonth } from "@/lib/dates";
import { DERIVABLE_CLASSES, type DayAmount } from "@/lib/finance/balance-history";
import {
  computeCoverage,
  EXACT_SOURCES,
  feedHealth,
  freshnessOf,
  monthRange,
  NEGATIVE_CHECK_CLASSES,
  STALE_HEALTH,
  statementDays,
  type CoverageCell,
  type CoverageIssue,
  type ExactAnchor,
  type FeedHealth,
  type Freshness,
  type TxOrigin,
} from "@/lib/finance/coverage";
import type { Scope } from "@/lib/scope";

/** Months shown in the grid at most (the issue list covers all history). */
export const COVERAGE_MONTHS = 24;
const MIN_MONTHS = 6;

export interface CoverageAccountView {
  id: string;
  name: string;
  accountClass: AccountClass;
  institutionName: string | null;
  mask: string | null;
  currency: string;
  visibility: "personal" | "shared";
  accessLevel: AccessLevel;
  freshness: Freshness;
  startDate: ISODate | null;
  lastTxDate: ISODate | null;
  cells: CoverageCell[];
  checks: { passed: number; failed: number };
  issues: CoverageIssue[];
}

/** A connection feeding the viewer's accounts. Never its free-text errors (they may be someone else's). */
export interface ConnectionHealthView {
  id: string;
  name: string;
  provider: ProviderId;
  health: FeedHealth;
  lastSuccessAt: string | null;
  /** How many of the viewer's listed accounts it feeds (its own, or merged into them). */
  accounts: number;
  mine: boolean;
  ownerName: string;
}

export interface CoveragePageData {
  today: ISODate;
  months: ISOMonth[];
  accounts: CoverageAccountView[];
  /** Worst first. */
  connections: ConnectionHealthView[];
}

const ORIGIN_SQL = sql`case
  when t.import_batch_id is not null then case when b.kind = 'plan' or lower(coalesce(b.file_name, '')) like '%.pdf' then 'statement' else 'csv' end
  when t.external_id ~ '^(merge:[^:]+:)?csv:' then 'csv'
  when t.external_id ~ '^(merge:[^:]+:)?email:' then 'email'
  when t.external_id ~ '^(merge:[^:]+:)?manual:' then 'manual'
  when acc.provider = 'manual' and t.external_id !~ '^merge:' then 'manual'
  else 'synced' end`;

const idList = (ids: string[]): SQL => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

const toCents = (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Amount out of range: ${v}`);
  return n;
};

function group<T>(rows: Iterable<T & { a: string }>): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.a) ?? [];
    list.push(r);
    out.set(r.a, list);
  }
  return out;
}

interface FeedRow {
  connectionId: string;
  provider: ProviderId;
  name: string;
  mine: boolean;
  ownerName: string;
  status: ConnectionStatus;
  lastSuccessAt: string | null;
}

interface Facts {
  counts: Map<string, { m: string; o: TxOrigin; n: number; first: string; last: string }[]>;
  balances: Map<string, { m: string; s: string; first: string }[]>;
  feeds: Map<string, FeedRow[]>;
  exact: Map<string, { d: string; c: string; s: string }[]>;
}

const FEED_COLUMNS = sql`c.id::text as cid, c.provider, c.display_name as name, u.display_name as owner, c.user_id::text as uid, c.status,
  to_char(c.last_success_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_success_at`;

/** What every view needs: transaction months by origin, balance months by source, feeds, exact balances. */
async function loadFacts(ids: string[], derivableIds: string[], viewerId: string): Promise<Facts> {
  const list = idList(ids);
  const [counts, balances, feeds, exact] = await Promise.all([
    db.execute<{ a: string; m: string; o: TxOrigin; n: number; first: string; last: string }>(sql`
      select t.account_id::text as a, to_char(t.date, 'YYYY-MM') as m, ${ORIGIN_SQL} as o,
             count(*)::int as n, min(t.date)::text as first, max(t.date)::text as last
      from transactions t
      join accounts acc on acc.id = t.account_id
      left join import_batches b on b.id = t.import_batch_id
      where t.account_id in (${list}) and t.status <> 'pending'
      group by 1, 2, 3
    `),
    db.execute<{ a: string; m: string; s: string; first: string }>(sql`
      select account_id::text as a, to_char(snapshot_date, 'YYYY-MM') as m, source as s, min(snapshot_date)::text as first
      from account_balance_snapshots
      where account_id in (${list}) and source <> 'derived'
      group by 1, 2, 3
    `),
    // An account is fed by its own connection, or by the duplicate feeds merged into it.
    db.execute<{ a: string; cid: string; provider: ProviderId; name: string; owner: string; uid: string; status: ConnectionStatus; last_success_at: string | null }>(sql`
      select a.id::text as a, ${FEED_COLUMNS}
      from accounts a join connections c on c.id = a.connection_id join users u on u.id = c.user_id
      where a.id in (${list}) and c.provider <> 'manual'
      union all
      select s.merged_into_id::text as a, ${FEED_COLUMNS}
      from accounts s join connections c on c.id = s.connection_id join users u on u.id = c.user_id
      where s.merged_into_id in (${list}) and c.provider <> 'manual'
    `),
    derivableIds.length
      ? db.execute<{ a: string; d: string; c: string; s: string }>(sql`
          select account_id::text as a, snapshot_date::text as d, balance_cents::text as c, source as s
          from account_balance_snapshots
          where account_id in (${idList(derivableIds)}) and source in (${sql.join([...EXACT_SOURCES].map((s) => sql`${s}`), sql`, `)})
        `)
      : Promise.resolve([] as { a: string; d: string; c: string; s: string }[]),
  ]);
  return {
    counts: group(counts),
    balances: group(balances),
    feeds: group(
      feeds.map((f) => ({
        a: f.a,
        connectionId: f.cid,
        provider: f.provider,
        name: f.name,
        mine: f.uid === viewerId,
        ownerName: f.owner,
        status: f.status,
        lastSuccessAt: f.last_success_at,
      })),
    ),
    exact: group(exact),
  };
}

function summarize(a: AccessibleAccount, facts: Facts, today: ISODate, now: Date) {
  const counts = facts.counts.get(a.id) ?? [];
  const exact = facts.exact.get(a.id) ?? [];
  const firstTxDate = counts.reduce<string | null>((m, r) => (!m || r.first < m ? r.first : m), null);
  const lastTxDate = counts.reduce<string | null>((m, r) => (!m || r.last > m ? r.last : m), null);
  const lastExact = exact.reduce<string | null>((m, r) => (!m || r.d > m ? r.d : m), null);
  const imported = exact.length > 0 || counts.some((r) => r.o === "statement" || r.o === "csv" || r.o === "email");
  const dataThrough = [lastTxDate, lastExact].reduce<string | null>((m, d) => (d && (!m || d > m) ? d : m), null);
  const feeds = facts.feeds.get(a.id) ?? [];
  const freshness = freshnessOf({ accountClass: a.accountClass, feeds, imported, dataThrough, today, now });
  return { counts, exact, firstTxDate, lastTxDate, feeds, freshness };
}

const HEALTH_ORDER: FeedHealth[] = ["reauth", "stale", "failing", "paused", "ok"];

/** Each connection feeding the listed accounts, once, with how many of them it feeds. */
function connectionHealth(facts: Facts, now: Date): ConnectionHealthView[] {
  const byId = new Map<string, ConnectionHealthView & { ids: Set<string> }>();
  for (const [accountId, feeds] of facts.feeds) {
    for (const f of feeds) {
      const cur =
        byId.get(f.connectionId) ??
        byId
          .set(f.connectionId, {
            id: f.connectionId,
            name: f.name,
            provider: f.provider,
            health: feedHealth(f, now),
            lastSuccessAt: f.lastSuccessAt,
            accounts: 0,
            mine: f.mine,
            ownerName: f.ownerName,
            ids: new Set(),
          })
          .get(f.connectionId)!;
      cur.ids.add(accountId);
    }
  }
  return [...byId.values()]
    .map(({ ids, ...c }) => ({ ...c, accounts: ids.size }))
    .sort((a, b) => HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health) || a.name.localeCompare(b.name));
}

export async function getCoveragePageData(auth: AuthContext, scope: Scope, today: ISODate, now = new Date()): Promise<CoveragePageData> {
  const accounts = (await listAccessibleAccounts(auth, scope)).filter((a) => !a.isHidden);
  const current = today.slice(0, 7);
  if (!accounts.length) return { today, months: monthRange(addMonths(current, -(MIN_MONTHS - 1)), current), accounts: [], connections: [] };

  const ids = accounts.map((a) => a.id);
  const derivableIds = accounts.filter((a) => DERIVABLE_CLASSES.has(a.accountClass)).map((a) => a.id);
  const negativeIds = accounts.filter((a) => NEGATIVE_CHECK_CLASSES.has(a.accountClass)).map((a) => a.id);
  const [facts, daily, negative] = await Promise.all([
    loadFacts(ids, derivableIds, auth.user.id),
    // Per day; a PDF statement's rows apart, with its stored closing date (see `statementDays`).
    derivableIds.length
      ? db.execute<{ a: string; d: string; sb: string | null; sc: string | null; c: string }>(sql`
          select t.account_id::text as a, t.date::text as d,
                 case when lower(coalesce(b.file_name, '')) like '%.pdf' then b.id::text end as sb,
                 case when lower(coalesce(b.file_name, '')) like '%.pdf' then b.details->>'closing' end as sc,
                 sum(t.amount_cents)::text as c
          from transactions t
          left join import_batches b on b.id = t.import_batch_id
          where t.account_id in (${idList(derivableIds)}) and t.status <> 'pending'
          group by 1, 2, 3, 4
        `)
      : Promise.resolve([] as { a: string; d: string; sb: string | null; sc: string | null; c: string }[]),
    negativeIds.length
      ? db.execute<{ a: string; d: string; c: string }>(sql`
          select account_id::text as a, snapshot_date::text as d, balance_cents::text as c
          from account_balance_snapshots
          where account_id in (${idList(negativeIds)}) and source = 'derived' and balance_cents < 0
        `)
      : Promise.resolve([] as { a: string; d: string; c: string }[]),
  ]);
  const dailyBy = group(daily);
  const negativeBy = group(negative);
  const toDay = (r: { d: string; c: string }): DayAmount => ({ date: r.d, cents: toCents(r.c) });

  const prepared = accounts.map((a) => ({ a, ...summarize(a, facts, today, now) }));
  const starts = prepared
    .map((p) => p.firstTxDate ?? (facts.balances.get(p.a.id) ?? []).reduce<string | null>((m, r) => (!m || r.first < m ? r.first : m), null))
    .filter((d): d is string => !!d)
    .map((d) => d.slice(0, 7));
  const earliest = starts.length ? starts.reduce((m, d) => (d < m ? d : m)) : current;
  let from = earliest > addMonths(current, -(COVERAGE_MONTHS - 1)) ? earliest : addMonths(current, -(COVERAGE_MONTHS - 1));
  if (from > addMonths(current, -(MIN_MONTHS - 1))) from = addMonths(current, -(MIN_MONTHS - 1));
  const months = monthRange(from, current);

  const views = prepared.map(({ a, counts, exact, firstTxDate, lastTxDate, feeds, freshness }): CoverageAccountView => {
    const balances = facts.balances.get(a.id) ?? [];
    const exactAnchors = exact.map((r): ExactAnchor => ({ date: r.d, cents: toCents(r.c), source: r.s }));
    const dayRows = dailyBy.get(a.id) ?? [];
    const closings = new Map(dayRows.filter((r) => r.sb).map((r) => [r.sb!, r.sc && isISODate(r.sc) ? r.sc : null]));
    const res = computeCoverage({
      accountClass: a.accountClass,
      today,
      months,
      monthCounts: counts.map((r) => ({ month: r.m, origin: r.o, count: r.n })),
      firstTxDate,
      lastTxDate,
      firstBalanceDate: balances.reduce<string | null>((m, r) => (!m || r.first < m ? r.first : m), null),
      fed: feeds.length > 0,
      balanceSources: balances.map((r) => ({ month: r.m, source: r.s })),
      daily: statementDays(
        dayRows.map((r) => ({ date: r.d, cents: toCents(r.c), statement: r.sb })),
        closings,
        exactAnchors,
      ),
      exactAnchors,
      negativeDerived: (negativeBy.get(a.id) ?? []).map(toDay),
    });
    return {
      id: a.id,
      name: a.customName || a.name,
      accountClass: a.accountClass,
      institutionName: a.institutionName,
      mask: a.mask,
      currency: a.currency,
      visibility: a.visibility,
      accessLevel: a.accessLevel,
      freshness,
      startDate: res.startDate,
      lastTxDate,
      cells: res.cells,
      checks: res.checks,
      issues: res.issues,
    };
  });
  return { today, months, accounts: views, connections: connectionHealth(facts, now) };
}

export interface StaleSummary {
  /** Connections that need reconnecting or haven't synced for days. */
  feeds: number;
  /** Imported accounts whose newest data is old. */
  imports: number;
}

/** The light version for Overview: only freshness, no checks. */
export async function getStaleSummary(auth: AuthContext, scope: Scope, today: ISODate, now = new Date()): Promise<StaleSummary> {
  const accounts = (await listAccessibleAccounts(auth, scope)).filter((a) => !a.isHidden);
  if (!accounts.length) return { feeds: 0, imports: 0 };
  const derivableIds = accounts.filter((a) => DERIVABLE_CLASSES.has(a.accountClass)).map((a) => a.id);
  const facts = await loadFacts(
    accounts.map((a) => a.id),
    derivableIds,
    auth.user.id,
  );
  let imports = 0;
  for (const a of accounts) {
    const { freshness } = summarize(a, facts, today, now);
    if (freshness.stale && freshness.kind === "imported") imports++;
  }
  const feeds = connectionHealth(facts, now).filter((c) => STALE_HEALTH.has(c.health)).length;
  return { feeds, imports };
}
