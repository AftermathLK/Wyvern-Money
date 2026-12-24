import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ISODate } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import { accountBalanceSnapshots, accounts, importBatches } from "@/lib/db/schema";
import { toCents, type Cents } from "@/lib/money";
import { DERIVED_SOURCE, STATEMENT_SOURCE } from "./balance-history";
import { driftOf, replay, signAt, type BalanceEvent, type DayBalance, type Drift, type Point, type Replayed } from "./balance-replay";
import { recordBalance } from "./entry-balance";
import { COPY_SOURCES, entryMovesBalance, HAND_SOURCE } from "./manual-entries";

/**
 * A PDF statement's balances on a cash or card account kept by hand, and Undo of any import on one (cron-safe). Every night such an
 * account's balance is copied onto the day, so a statement nearly always closes on a day that has one. It takes the copy's place, and
 * what was copied after it follows, the current balance included, as after an emailed statement (`recordBalance`); a balance a person
 * typed stays, and so does everything after it. Undo works the balances out again without the import (`balance-replay.ts`), so an
 * import only keeps what can't be read anywhere else once it is in: the balances its own took the place of, and `drift`.
 */

export const IMPORT_SOURCE = "import";
const EMAIL_SOURCE = "email";
const CURRENT = "current";

/** A balance an import's own took the place of. `at`: when it was recorded (microseconds; missing in imports of older versions). */
interface Hidden extends Point {
  at?: number;
}
/** In `import_batches.details.statement`, amounts in the stored sign. */
export interface StatementDetails {
  accountId: string;
  /** The days its balances were recorded on. */
  dates: ISODate[];
  opening?: Point | null;
  closing?: Point | null;
  /** The account's balance followed it. */
  follows?: boolean;
  copies?: (Hidden & { source: string })[];
  emailed?: Hidden[];
  /** Older versions: what followed it, before and after. */
  moved?: Record<string, [was: Cents, became: Cents]>;
}
/** What a balance file's day replaced. `counted`: a typed balance as it was typed (entries of its day have moved it since). */
export type Replaced = [cents: Cents, source: string, at?: number | null, counted?: Cents];
/** `import_batches.details`, as far as balances go: a statement's, or a balance file's. */
export interface BalanceDetails {
  statement?: StatementDetails;
  inserted?: ISODate[];
  replaced?: Record<ISODate, Replaced>;
  /** Every day of the file, those it left alone too. */
  writtenValues?: Record<ISODate, Cents>;
  /** Of these, days another import had the same balance for: this file's too, once that one is undone. */
  same?: ISODate[];
  drift?: Drift[];
}

/** Whether a statement moves this account's balance: kept by hand, with no bank feed merged into it. */
export async function followsStatements(trx: Tx, account: { id: string; provider: string; accountClass: Parameters<typeof entryMovesBalance>[0]["accountClass"] }) {
  if (!entryMovesBalance(account)) return false;
  const [feed] = await trx.select({ id: accounts.id }).from(accounts).where(eq(accounts.mergedIntoId, account.id)).limit(1);
  return !feed;
}

const micros = (column: string) => sql.raw(`(extract(epoch from ${column}) * 1000000)::bigint::text`);
const ownedByImport = (source: string) => source === STATEMENT_SOURCE || source === IMPORT_SOURCE;

interface Batch {
  id: string;
  at: number;
  /** As stored, and as this version would have written it. */
  stored: BalanceDetails;
  details: BalanceDetails;
}
interface Records {
  current: Cents;
  days: Map<ISODate, { cents: Cents; source: string; at: number }>;
  batches: Batch[];
  events: BalanceEvent[];
  /** The database's clock: when this change is made. */
  now: number;
}

/** The days an event has a balance for, if it is one that may have been there first. */
const datesOf = (e: BalanceEvent): ISODate[] =>
  e.kind === "copy" || e.kind === "count" ? [e.date] : e.kind === "stated" || (e.kind === "file" && !e.unless) ? e.points.map((p) => p.date) : [];

/** Every recorded balance and transaction of a hand-kept account, as the events that decided its balances. */
async function recordsOf(trx: Tx, accountId: string): Promise<Records> {
  const [account] = await trx.execute<{ c: string; now: string; turned: number[] | null }>(
    sql`select current_balance_cents::text as c, ${micros("now()")} as now, metadata->'turned' as turned from accounts where id = ${accountId}::uuid`,
  );
  const turns = account?.turned ?? [];
  const snapshots = await trx.execute<{ d: ISODate; c: string; s: string; at: string }>(sql`
    select snapshot_date::text as d, balance_cents::text as c, source as s, ${micros("updated_at")} as at
    from account_balance_snapshots where account_id = ${accountId}::uuid and source <> ${DERIVED_SOURCE}`);
  const rows = await trx.execute<{ id: string; d: ISODate; c: string; moves: boolean; at: string }>(sql`
    select id::text as id, date::text as d, amount_cents::text as c, ${micros("created_at")} as at,
      (external_id like 'manual:%' or external_id like 'email:%') and coalesce(raw_payload->>'movesBalance', '') = 'true' as moves
    from transactions where account_id = ${accountId}::uuid and status <> 'pending'`);
  const imports = await trx.execute<{ id: string; at: string; details: BalanceDetails }>(sql`
    select id::text as id, ${micros("created_at")} as at, details from import_batches
    where undone_at is null and (details->'statement'->>'accountId' = ${accountId} or (kind = 'balances' and account_id = ${accountId}::uuid))
    order by created_at, id`);

  const days: Records["days"] = new Map(snapshots.map((s) => [s.d, { cents: toCents(s.c), source: s.s, at: Number(s.at) }]));
  const batches: Batch[] = imports.map((b) => ({ id: b.id, at: Number(b.at), stored: b.details, details: inThisVersion(b.details, Number(b.at)) }));
  const events: BalanceEvent[] = rows.map((r) => ({ kind: r.moves ? "entry" : "row", id: r.id, date: r.d, cents: toCents(r.c), at: Number(r.at), by: null }));
  events.push(...turns.map((at): BalanceEvent => ({ kind: "turn", at, by: null })));
  const single = (date: ISODate, cents: Cents, source: string, at: number): BalanceEvent =>
    source === HAND_SOURCE || source === "sync"
      ? { kind: "count", date, cents, source, at, by: null }
      : COPY_SOURCES.has(source)
        ? { kind: "copy", date, source, at, by: null }
        : { kind: source === EMAIL_SOURCE ? "stated" : "file", source, points: [{ date, cents }], at, by: null };

  const own = new Set<string>();
  for (const { id, at, details } of batches) {
    const st = details.statement;
    if (st) {
      const points = [st.opening, st.closing].filter((p): p is Point => !!p);
      if (st.follows) events.push({ kind: "stated", source: STATEMENT_SOURCE, points, at, by: id });
      else events.push({ kind: "file", source: STATEMENT_SOURCE, points: points.filter((p) => st.dates.includes(p.date)), at, by: id });
      for (const d of st.dates) own.add(`${STATEMENT_SOURCE} ${d}`);
      for (const c of st.copies ?? []) events.push(single(c.date, c.cents, c.source, c.at!));
      for (const m of st.emailed ?? []) events.push(single(m.date, m.cents, EMAIL_SOURCE, m.at!));
    }
    const written = [...(details.inserted ?? []), ...Object.keys(details.replaced ?? {})];
    if (written.length || details.writtenValues) {
      const others = Object.entries(details.writtenValues ?? {}).flatMap(([date, cents]) => (written.includes(date) ? [] : [{ date, cents }]));
      const points = written.flatMap((date) => {
        const cents = details.writtenValues?.[date] ?? (days.get(date)?.source === IMPORT_SOURCE ? days.get(date)!.cents : null);
        return cents === null ? [] : [{ date, cents }];
      });
      const [same, left] = [others.filter((p) => details.same?.includes(p.date)), others.filter((p) => !details.same?.includes(p.date))];
      const file = { kind: "file" as const, source: IMPORT_SOURCE, at, by: id };
      events.push({ ...file, points }, { ...file, points: same, unless: "import's" }, { ...file, points: left, unless: "any" });
      for (const d of written) own.add(`${IMPORT_SOURCE} ${d}`);
      // Another import's balance under it comes with that import, for as long as it stands.
      for (const [date, [cents, source, when, counted]] of Object.entries(details.replaced ?? {})) {
        if (!ownedByImport(source)) events.push(single(date, counted ?? cents, source, when!));
      }
    }
    for (const d of details.drift ?? []) events.push({ kind: "drift", ...d, by: null });
  }
  for (const [date, s] of days) {
    if (own.has(`${s.source} ${date}`)) continue;
    // What was typed: entries of that day added since have moved the balance as it is stored.
    const since = s.source === HAND_SOURCE ? rows.filter((r) => r.moves && r.d === date && Number(r.at) > s.at) : [];
    events.push(single(date, since.reduce((c, r) => c - signAt(Number(r.at), turns) * toCents(r.c), s.cents), s.source, s.at));
  }
  // A file leaves a day alone because it has a balance. If nothing on record was there yet, it was a nightly copy that an emailed or
  // typed balance took the place of since: they keep no word of it.
  const first = new Map<ISODate, number>();
  for (const e of events) for (const date of datesOf(e)) if (e.at < (first.get(date) ?? Infinity)) first.set(date, e.at);
  for (const e of [...events]) {
    if (e.kind !== "file" || e.unless !== "any") continue;
    for (const { date } of e.points) {
      if ((first.get(date) ?? Infinity) < e.at) continue;
      events.push({ kind: "copy", date, source: "cron", at: e.at - 1, by: null });
      first.set(date, e.at - 1);
    }
  }
  // Older versions kept what each balance was instead of how far that is from the records.
  for (const b of batches) {
    const was = b.details.drift ? null : wasBefore(b.stored);
    if (!was) continue;
    const then = replay(events.filter((e) => e.at < b.at));
    const drift = driftOf(then, { current: was.current ?? then.current.cents, days: was.days }, b.at, "");
    if (!drift) continue;
    b.details = { ...b.details, drift: [drift] };
    events.push({ kind: "drift", ...drift, by: null });
  }
  return { current: toCents(account?.c ?? 0), days, batches, events, now: Number(account?.now ?? 0) };
}

/** An older import's details with what they lack: when a balance it hid was recorded (just before it), and that the account followed it. */
function inThisVersion(details: BalanceDetails, at: number): BalanceDetails {
  const dated = <T extends Hidden>(h: T): T => ({ ...h, at: h.at ?? at - 1 });
  const out: BalanceDetails = { ...details };
  if (details.statement) {
    const { moved, ...st } = details.statement;
    out.statement = {
      ...st,
      ...(st.follows || moved || st.copies ? { follows: true } : {}),
      ...(st.copies ? { copies: st.copies.map(dated) } : {}),
      ...(st.emailed ? { emailed: st.emailed.map(dated) } : {}),
    };
  }
  if (details.replaced) {
    out.replaced = Object.fromEntries(
      Object.entries(details.replaced).map(([d, [cents, source, when, counted]]) => [d, counted === undefined ? [cents, source, when ?? at - 1] : [cents, source, when ?? at - 1, counted]] as [ISODate, Replaced]),
    );
  }
  return out;
}

/** What an older import noted of the balances it changed. */
function wasBefore({ statement: st, replaced }: BalanceDetails) {
  const days = new Map<ISODate, { cents: Cents; source: string }>();
  for (const [date, [cents]] of Object.entries(st?.moved ?? {})) if (date !== CURRENT) days.set(date, { cents, source: "cron" });
  for (const c of st?.copies ?? []) if (c.at === undefined) days.set(c.date, c);
  for (const [date, [cents, source, when]] of Object.entries(replaced ?? {})) if (when == null) days.set(date, { cents, source });
  const current = st?.moved?.[CURRENT]?.[0];
  return days.size || current !== undefined ? { current, days } : null;
}

/** For a balance file about to take `dates` of a hand-kept account, its days starting on `first`: what each holds, and `drift`. */
export async function replacedByFile(trx: Tx, accountId: string, first: ISODate, dates: ISODate[]): Promise<{ replaced: Record<ISODate, Replaced>; drift?: Drift[] }> {
  const records = await recordsOf(trx, accountId);
  const replaced: Record<ISODate, Replaced> = {};
  for (const date of dates) {
    const s = records.days.get(date);
    if (!s) continue;
    const typed = s.source === HAND_SOURCE ? records.events.find((e) => e.kind === "count" && e.date === date && e.at === s.at) : undefined;
    replaced[date] = typed?.kind === "count" ? [s.cents, s.source, s.at, typed.cents] : [s.cents, s.source, s.at];
  }
  const drift = driftOf(replay(records.events), records, records.now, first);
  return { replaced, ...(drift ? { drift: [drift] } : {}) };
}

/** Record them, the import's rows being in already (what follows a balance counts the rows after it). The caller holds the lock. */
export async function recordStatementBalances(
  trx: Tx,
  accountId: string,
  points: Point[],
): Promise<{ statement: Pick<StatementDetails, "dates" | "follows" | "copies" | "emailed">; drift?: Drift[] }> {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  if (!sorted.length) return { statement: { dates: [] } };
  const records = await recordsOf(trx, accountId);
  const drift = driftOf(replay(records.events), records, records.now, sorted[0].date);
  const emailed: Hidden[] = [];
  const copies: NonNullable<StatementDetails["copies"]> = [];
  const dates: ISODate[] = [];
  for (const p of sorted) {
    const on = records.days.get(p.date);
    // The bank's emailed balance gives way to the statement itself.
    if (on?.source === EMAIL_SOURCE) {
      emailed.push({ date: p.date, cents: on.cents, at: on.at });
      await trx
        .delete(accountBalanceSnapshots)
        .where(and(eq(accountBalanceSnapshots.accountId, accountId), eq(accountBalanceSnapshots.snapshotDate, p.date), eq(accountBalanceSnapshots.source, EMAIL_SOURCE)));
    }
    if (!(await recordBalance(trx, accountId, p.date, p.cents, STATEMENT_SOURCE)).recorded) continue;
    dates.push(p.date);
    if (on && COPY_SOURCES.has(on.source)) copies.push({ date: p.date, cents: on.cents, source: on.source, at: on.at });
  }
  return {
    statement: { dates, follows: true, ...(copies.length ? { copies } : {}), ...(emailed.length ? { emailed } : {}) },
    ...(drift ? { drift: [drift] } : {}),
  };
}

/**
 * Undo of an import on a hand-kept account, before its transactions (`rowIds`) are deleted and it is marked undone: every balance
 * becomes what it would be without them. What the import's own balances had taken the place of comes back, or moves on to the
 * import whose balance is there now. The caller holds the account's lock.
 */
export async function undoImportBalances(trx: Tx, accountId: string, batchId: string, rowIds: ReadonlySet<string>) {
  const records = await recordsOf(trx, accountId);
  const [now, without] = [replay(records.events), replay(records.events.filter((e) => e.by !== batchId && !("id" in e && rowIds.has(e.id))))];
  await moveBalances(trx, accountId, records, now, without);
  await tellTheOthers(trx, records.batches, batchId, now, without);
}

/**
 * An entry or alert on a hand-kept account takes another day or amount (`to`), comes from another account, or goes (null): called
 * before its row changes, every balance becomes what it would be had it always been so. What the balances count depends on what came
 * after it was added, not on what is recorded now. `countedOn` = the balance recorded later that counts it, when the current one
 * doesn't move with it. The caller holds the account's lock.
 */
export async function changeEntryBalance(trx: Tx, accountId: string, entryId: string, to: Point | null): Promise<{ countedOn: ISODate | null }> {
  const records = await recordsOf(trx, accountId);
  const [row] = await trx.execute<{ d: ISODate; at: string }>(sql`select date::text as d, ${micros("created_at")} as at from transactions where id = ${entryId}::uuid`);
  const at = Number(row.at);
  const others = records.events.filter((e) => !("id" in e && e.id === entryId));
  const [now, without] = [replay(records.events), replay(others)];
  const next = to ? replay([...others, { kind: "entry", id: entryId, ...to, at, by: null }]) : without;
  await moveBalances(trx, accountId, records, now, next);
  const [withIt, date] = to ? [next, to.date] : [now, row.d];
  if (withIt.current.cents !== without.current.cents) return { countedOn: null };
  const counts = (d: ISODate, b: DayBalance) => !COPY_SOURCES.has(b.source) && (d > date || (d === date && b.source === HAND_SOURCE && b.at > at));
  return { countedOn: [...withIt.days].flatMap(([d, b]) => (counts(d, b) ? [d] : [])).sort()[0] ?? null };
}

/**
 * An alert's row that was added a moment ago although the alert came long before (its `created_at` says when): it moves the balances
 * recorded since only where it would have then, never one that counted it already. The caller holds the account's lock.
 */
export async function countAsOfThen(trx: Tx, accountId: string, entryId: string) {
  const records = await recordsOf(trx, accountId);
  await moveBalances(trx, accountId, records, replay(records.events.filter((e) => !("id" in e && e.id === entryId))), replay(records.events));
}

/**
 * From what the records come to (`now`) to what they would (`next`): each stored balance moves by the difference, or becomes what
 * they say when it follows another typed or stated balance then.
 */
async function moveBalances(trx: Tx, accountId: string, records: Records, now: Replayed, next: Replayed) {
  const set: { d: ISODate; c: Cents; s: string; at: number }[] = [];
  const gone: ISODate[] = [];
  for (const [date, is] of now.days) {
    const [was, stored] = [next.days.get(date), records.days.get(date)];
    // A day that doesn't hold what the records say is left alone.
    if (!stored || stored.source !== is.source) continue;
    if (!was) gone.push(date);
    else if (was.source !== is.source || was.by !== is.by || was.at !== is.at || was.from !== is.from) set.push({ d: date, c: toCents(was.cents), s: was.source, at: was.at });
    else if (was.cents !== is.cents) set.push({ d: date, c: toCents(stored.cents + was.cents - is.cents), s: stored.source, at: stored.at });
  }
  if (gone.length) {
    await trx.delete(accountBalanceSnapshots).where(and(eq(accountBalanceSnapshots.accountId, accountId), inArray(accountBalanceSnapshots.snapshotDate, gone)));
  }
  if (set.length) {
    // `updated_at` = when the balance was recorded, not now: it tells whether an entry came before or after it.
    await trx.execute(sql`
      update account_balance_snapshots s
      set balance_cents = x.c, source = x.s, updated_at = timestamptz 'epoch' + x.at * interval '1 microsecond'
      from jsonb_to_recordset(${JSON.stringify(set)}::text::jsonb) as x(d date, c bigint, s text, at bigint)
      where s.account_id = ${accountId}::uuid and s.snapshot_date = x.d`);
  }
  const current = next.current.from === now.current.from ? records.current + next.current.cents - now.current.cents : next.current.cents;
  if (current !== records.current) {
    await trx
      .update(accounts)
      .set({ currentBalanceCents: toCents(current), balanceUpdatedAt: new Date(), updatedAt: new Date() })
      .where(eq(accounts.id, accountId));
  }
}

/**
 * The imports left behind take note of the days their balances would have been recorded on and what they would have taken the place
 * of, had the undone one never been; its `drift` goes on to the first of them.
 */
async function tellTheOthers(trx: Tx, batches: Batch[], batchId: string, now: Replayed, then: Replayed) {
  let drift = batches.find((b) => b.id === batchId)?.details.drift ?? [];
  for (const b of batches) {
    if (b.id === batchId) continue;
    const details = { ...b.details };
    if (drift.length) details.drift = [...(details.drift ?? []), ...drift];
    drift = [];
    for (const [date, under] of changedDays(now.wrote.get(b.id), then.wrote.get(b.id))) {
      if (details.statement) {
        const st = details.statement;
        const others = <T extends Point>(points: T[] | undefined) => (points ?? []).filter((p) => p.date !== date);
        const hid = under && { date, cents: under.cents, at: under.at };
        details.statement = {
          ...st,
          dates: [...st.dates.filter((d) => d !== date), ...(under === undefined ? [] : [date])].sort(),
          copies: [...others(st.copies), ...(hid && COPY_SOURCES.has(under.source) ? [{ ...hid, source: under.source }] : [])],
          emailed: [...others(st.emailed), ...(hid && under.source === EMAIL_SOURCE ? [hid] : [])],
        };
      } else {
        const replaced = { ...details.replaced };
        delete replaced[date];
        if (under) replaced[date] = under.typed === undefined ? [under.cents, under.source, under.at] : [under.cents, under.source, under.at, under.typed];
        details.replaced = replaced;
        details.inserted = [...(details.inserted ?? []).filter((d) => d !== date), ...(under === null ? [date] : [])];
      }
    }
    if (JSON.stringify(details) !== JSON.stringify(b.stored)) {
      await trx.update(importBatches).set({ details: details as Record<string, unknown> }).where(eq(importBatches.id, b.id));
    }
  }
}

type Wrote = ReadonlyMap<ISODate, DayBalance | null>;
/** The days an import would have written otherwise: over what (null = nothing there), or not at all (undefined). */
function changedDays(now: Wrote = new Map(), then: Wrote = new Map()) {
  const same = (a?: DayBalance | null, b?: DayBalance | null) => (a && b ? a.source === b.source && a.at === b.at : a === b);
  return [...new Set([...now.keys(), ...then.keys()])].flatMap((date) => (same(now.get(date), then.get(date)) ? [] : [[date, then.get(date)] as const]));
}

/** The account's balance files that had replaced a balance which goes now: what that one had replaced is under them instead, or nothing. */
export async function forgetReplaced(trx: Tx, accountId: string, goes: (date: ISODate, source: string) => boolean, under: ReadonlyMap<ISODate, Replaced> = new Map()) {
  const files = await trx
    .select({ id: importBatches.id, details: importBatches.details })
    .from(importBatches)
    .where(and(eq(importBatches.accountId, accountId), eq(importBatches.kind, "balances"), isNull(importBatches.undoneAt)));
  for (const f of files) {
    const details = f.details as BalanceDetails;
    const gone = Object.entries(details.replaced ?? {}).flatMap(([date, [, source]]) => (goes(date, source) ? [date] : []));
    if (!gone.length) continue;
    const replaced = { ...details.replaced };
    for (const date of gone) {
      delete replaced[date];
      if (under.has(date)) replaced[date] = under.get(date)!;
    }
    const inserted = [...(details.inserted ?? []), ...gone.filter((d) => !under.has(d))];
    await trx.update(importBatches).set({ details: { ...f.details, replaced, inserted } }).where(eq(importBatches.id, f.id));
  }
}

/**
 * Undo of a statement on any other account (a bank feed's, or one whose type changed since), where balances are only recorded: its
 * own go, the emailed or copied ones it took the place of come back, and a balance file imported over it forgets it.
 */
export async function removeStatementBalances(trx: Tx, batchId: string, st: StatementDetails) {
  if (!st.dates.length) return;
  const onAccount = eq(accountBalanceSnapshots.accountId, st.accountId);
  await trx.delete(accountBalanceSnapshots).where(and(onAccount, inArray(accountBalanceSnapshots.snapshotDate, st.dates), eq(accountBalanceSnapshots.source, STATEMENT_SOURCE)));
  const under = [...(st.copies ?? []), ...(st.emailed ?? []).map((m) => ({ ...m, source: EMAIL_SOURCE }))];
  if (under.length) {
    // A day someone recorded again since stays.
    await trx
      .insert(accountBalanceSnapshots)
      .values(under.map((u) => ({ accountId: st.accountId, snapshotDate: u.date, balanceCents: u.cents, source: u.source, ...(u.at ? { updatedAt: new Date(u.at / 1000) } : {}) })))
      .onConflictDoNothing();
  }
  const hid = new Map(under.map((u): [ISODate, Replaced] => [u.date, [u.cents, u.source, u.at]]));
  await forgetReplaced(trx, st.accountId, (date, source) => source === STATEMENT_SOURCE && st.dates.includes(date), hid);
  await daysToOthers(trx, st.accountId, batchId, st.dates);
}

/**
 * On such an account, once an undone import's balances (`dates`) are gone or what they had replaced is back: another import that
 * had a balance for the day too, and left it alone because of them, records it now.
 */
export async function daysToOthers(trx: Tx, accountId: string, batchId: string, dates: ISODate[]) {
  if (!dates.length) return;
  const onAccount = eq(accountBalanceSnapshots.accountId, accountId);
  const days = new Map(
    (await trx.select({ date: accountBalanceSnapshots.snapshotDate, cents: accountBalanceSnapshots.balanceCents, source: accountBalanceSnapshots.source, at: sql<string>`${micros("updated_at")}` })
      .from(accountBalanceSnapshots)
      .where(and(onAccount, inArray(accountBalanceSnapshots.snapshotDate, dates)))).map((d) => [d.date, d]),
  );
  const others = await trx.execute<{ id: string; at: string; details: BalanceDetails }>(sql`
    select id::text as id, ${micros("created_at")} as at, details from import_batches
    where undone_at is null and id <> ${batchId}::uuid
      and (details->'statement'->>'accountId' = ${accountId} or (kind = 'balances' and account_id = ${accountId}::uuid))
    order by created_at, id`);
  for (const o of others) {
    const { statement: st, writtenValues, same } = o.details;
    const file = st?.accountId !== accountId;
    const has = file ? Object.entries(writtenValues ?? {}) : [st.opening, st.closing].flatMap((p) => (p ? [[p.date, p.cents] as const] : []));
    const details = structuredClone(o.details);
    let took = false;
    for (const [date, cents] of has) {
      const on = days.get(date);
      // Never over a balance that came after it: a newer file's correction stays.
      if (!dates.includes(date) || (on && (!same?.includes(date) || on.cents === cents || Number(on.at) > Number(o.at)))) continue;
      const source = file ? IMPORT_SOURCE : STATEMENT_SOURCE;
      const day = { accountId, snapshotDate: date, balanceCents: cents, source, updatedAt: new Date(Number(o.at) / 1000) };
      await trx.insert(accountBalanceSnapshots).values(day)
        .onConflictDoUpdate({ target: [accountBalanceSnapshots.accountId, accountBalanceSnapshots.snapshotDate], set: { balanceCents: cents, source, updatedAt: day.updatedAt } });
      if (!file) details.statement!.dates = [...new Set([...st.dates, ...details.statement!.dates, date])].sort();
      else if (on) details.replaced = { ...details.replaced, [date]: [on.cents, on.source, Number(on.at)] };
      else details.inserted = [...(details.inserted ?? []), date];
      days.set(date, { date, cents, source, at: o.at });
      took = true;
    }
    if (took) await trx.update(importBatches).set({ details: details as Record<string, unknown> }).where(eq(importBatches.id, o.id));
  }
}
