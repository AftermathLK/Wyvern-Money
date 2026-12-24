/**
 * The life of a card charge: pending, posted under another id or with a tip, listed by one bank feed or by several of one real
 * account, worked on by a person meanwhile. Each case says what the banks list day by day, the total every page must show, and at
 * the end the exact rows with what the person had set. Runs only against a scratch database, like `actions.db.test.ts`:
 *   DM_TEST_DATABASE_URL=postgres://…/scratch npx tsx --test src/lib/db/charges.db.test.ts
 * About three minutes in one go. `DM_TEST_PART=0/6` runs the first of six parts (each on a database of its own, side by side);
 * `DM_TEST_SEEDS=1-40` more of the made-up lives at the end. Every test makes a household and deletes it. Never real data.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import type { SessionUser } from "@/lib/auth/access";
import type { NormalizedTransaction, SyncResult } from "@/lib/providers/types";

const url = process.env.DM_TEST_DATABASE_URL?.trim();
const skip = url ? false : "set DM_TEST_DATABASE_URL to a scratch database to run";
if (url) process.env.DATABASE_URL = url;
process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
const [part, parts] = (process.env.DM_TEST_PART?.trim() || "0/1").split("/").map(Number);
const seeds = (process.env.DM_TEST_SEEDS?.trim() || "1-2").split("-").map(Number);

const load = createRequire(__filename);
/** Puts something else in a module's place, for everything loaded after it. */
function stand(id: string, exports: object) {
  const filename = load.resolve(id);
  load.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeJS.Module;
}

type S = typeof import("@/lib/db/schema");
type Account = S["accounts"]["$inferSelect"];
type Row = S["transactions"]["$inferSelect"];
let db: typeof import("@/lib/db").db;
let s: S;
let access: typeof import("@/lib/auth/access");
let A: typeof import("@/lib/actions/accounts");
let Tr: typeof import("@/lib/actions/transactions");
let demo: typeof import("@/lib/providers/demo").demoAdapter;
let runConnectionSync: typeof import("@/lib/providers/sync-engine").runConnectionSync;
let day: (n: number) => string;
let house: S["households"]["$inferSelect"];
let me: SessionUser;

async function ok<T>(answer: Promise<{ ok: true; data: T } | { ok: false; error: string }>): Promise<T> {
  const r = await answer;
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.data;
}
async function card(name: string): Promise<Account> {
  const [conn] = await db.insert(s.connections).values({ householdId: house.id, userId: me.id, provider: "demo", displayName: name }).returning();
  const [a] = await db
    .insert(s.accounts)
    .values({ householdId: house.id, createdByUserId: me.id, connectionId: conn.id, provider: "demo", externalId: randomUUID(), name, accountClass: "credit_card", currentBalanceCents: -1 })
    .returning();
  await db.insert(s.accountMembers).values({ accountId: a.id, userId: me.id, accessLevel: "owner" });
  return a;
}
const rowsOf = (a: { id: string }) => db.select().from(s.transactions).where(eq(s.transactions.accountId, a.id)).orderBy(s.transactions.date, s.transactions.amountCents);
async function sync(a: Account, says: Omit<NormalizedTransaction, "accountExternalId">[], removed: string[] = [], more: Partial<SyncResult> = {}) {
  demo.syncConnection = async () => ({
    accounts: [], holdings: [], warnings: [], removedTransactionExternalIds: removed, transactions: says.map((t) => ({ ...t, accountExternalId: a.externalId })), ...more,
  });
  const r = await runConnectionSync(a.connectionId!, { trigger: "manual", userId: me.id });
  assert.equal(r.status, "success", r.message ?? undefined);
}
const merge = (kept: Account, ...feeds: Account[]) => ok(A.mergeAccountsAction({ keepId: kept.id, mergeIds: feeds.map((f) => f.id) }));
const unmerge = (feed: Account) => ok(A.unmergeAccountAction({ accountId: feed.id }));

/**
 * How a feed tells of its charges: "lists" gives everything it has each time, so a pending charge just stops being there (SimpleFIN);
 * "names" gives what is new and says which pending charge it replaces (Plaid); "posted" knows no pending ones.
 */
type Style = "lists" | "names" | "posted";
/** A charge as a feed lists it: its id there, cents, the day it was made and, once posted, that day. */
interface Said {
  id: string;
  cents: number;
  made: number;
  posted?: number;
  name: string;
  replaces?: string;
}
const CAFE = "Cedar Cafe";
const pending = (id: string, cents: number, made: number, name = CAFE): Said => ({ id, cents, made, name });
const posted = (id: string, cents: number, made: number, on: number, more: { name?: string; replaces?: string } = {}): Said => ({ id, cents, made, posted: on, name: CAFE, ...more });

/** What a person does to a charge. */
type Work = "note" | "category" | "split" | "receipt" | "refund" | "locked" | "transfer";
const ALL: Work[] = ["note", "category", "receipt", "refund"];
const SPLIT: Work[] = ["note", "split", "receipt"];

class Life {
  now = 0;
  constructor(
    readonly feeds: Account[],
    readonly styles: Style[],
    readonly kept: Account,
    /** Whether the banks say of a posted charge which day it was made. */
    readonly saysDay: boolean,
    readonly category: string,
  ) {}

  other = () => this.feeds.find((f) => f.id !== this.kept.id)!;
  rows = () => rowsOf(this.kept);

  /** Lets days pass: everything stored gets older, since the app's own "today" can't be moved. */
  async at(to: number) {
    const k = to - this.now;
    this.now = to;
    if (!k) return;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('dm.lock', 'off', true), set_config('dm.actor', 'quiet', true)`);
      await tx.execute(sql`
        update transactions set date = date - ${k}::int, authorized_date = authorized_date - ${k}::int, created_at = created_at - make_interval(days => ${k}::int)
        where household_id = ${house.id}`);
      await tx.execute(sql`
        update transaction_aliases set created_at = created_at - make_interval(days => ${k}::int), reported = case when reported is not null then reported
          || jsonb_build_object('date', ((reported->>'date')::date - ${k}::int)::text, 'authorizedDate', ((reported->>'authorizedDate')::date - ${k}::int)::text) end
        where household_id = ${house.id}`);
      await tx.execute(sql`update expected_refunds set expected_by = expected_by - ${k}::int where household_id = ${house.id}`);
    });
  }

  /** What a feed lists today. */
  async lists(feed: number, ...said: Said[]) {
    const [a, style] = [this.feeds[feed], this.styles[feed]];
    const rows = said
      .filter((c) => style !== "posted" || c.posted !== undefined)
      .map((c) => ({
        externalId: c.id,
        amountCents: -c.cents,
        date: day((c.posted ?? c.made) - this.now),
        authorizedDate: this.saysDay || c.posted === undefined ? day(c.made - this.now) : null,
        description: c.name,
        pending: c.posted === undefined,
        currency: "USD",
        raw: {},
        ...(style === "names" && c.replaces ? { replacesExternalId: c.replaces } : {}),
      }));
    const gone = style === "names" ? said.flatMap((c) => c.replaces ?? []) : [];
    await sync(a, rows, gone, style === "lists" ? { pendingListedFor: [a.externalId] } : {});
  }
  /** A pending charge that comes to nothing. */
  async drops(feed: number, id: string) {
    if (this.styles[feed] === "lists") await this.lists(feed);
    else await sync(this.feeds[feed], [], [id]);
  }

  /** The total every page shows today. */
  async total(cents: number, why = "") {
    const rows = await this.rows();
    assert.equal(
      rows.reduce((x, r) => x - r.amountCents, 0),
      cents,
      `day ${this.now}${why && ` (${why})`}: ${rows.map((r) => `${r.externalId.replace(/^merge:[^:]+:/, "")} ${-r.amountCents} ${r.status}`).join(", ")}`,
    );
  }

  /** A person works on the row of this amount, of that day where several have it. */
  async work(cents: number, made: number, ...what: Work[]) {
    const all = (await this.rows()).filter((r) => r.amountCents === -cents);
    const row = all.find((r) => (r.authorizedDate ?? r.date) === day(made - this.now)) ?? all[0];
    const on = { householdId: house.id, transactionId: row.id };
    for (const w of what) {
      if (w === "note") await ok(Tr.updateTransactionAction({ id: row.id, notes: "mine" }));
      if (w === "category") await ok(Tr.bulkCategorizeAction({ ids: [row.id], categoryId: this.category }));
      if (w === "transfer") await ok(Tr.setTransferAction({ id: row.id, isTransfer: true }));
      if (w === "split") {
        const part = -Math.round(cents * 0.4);
        await ok(Tr.saveSplitsAction({ id: row.id, parts: [part, row.amountCents - part].map((amountCents) => ({ amountCents, categoryId: null })) }));
      }
      if (w === "receipt") await db.insert(s.transactionReceipts).values({ ...on, uploadedByUserId: me.id, fileName: "test.jpg", contentType: "image/jpeg", sizeBytes: 1, sha256: randomUUID() });
      if (w === "refund") await db.insert(s.expectedRefunds).values({ ...on, createdByUserId: me.id, amountCents: 100, expectedBy: day(20) });
      if (w === "locked") {
        const [lock] = await db
          .insert(s.reconciliations)
          .values({ householdId: house.id, accountId: this.kept.id, periodStart: day(-20), closingDate: day(0), openingBalanceCents: 0, closingBalanceCents: -cents, lockedByUserId: me.id })
          .returning();
        await db.update(s.transactions).set({ reconciliationId: lock.id }).where(eq(s.transactions.id, row.id));
      }
    }
  }
  private async workOn(r: Row): Promise<string> {
    const [n] = await db.execute<{ receipts: number; refunds: number; parts: number; sum: string | null }>(sql`
      select (select count(*)::int from transaction_receipts where transaction_id = ${r.id}) as receipts, (select count(*)::int from expected_refunds where transaction_id = ${r.id}) as refunds,
        (select count(*)::int from transaction_splits where transaction_id = ${r.id}) as parts, (select sum(amount_cents)::text from transaction_splits where transaction_id = ${r.id}) as sum`);
    if (r.isSplit) assert.deepEqual([n.parts, Number(n.sum)], [2, r.amountCents], "the split adds up");
    const has: [Work, boolean][] = [
      ["note", r.notes === "mine"],
      ["category", r.categoryId === this.category && r.categorizedBy === "user"],
      ["split", r.isSplit],
      ["receipt", n.receipts > 0],
      ["refund", n.refunds > 0],
      ["locked", !!r.reconciliationId],
      ["transfer", r.isTransfer && r.transferUserSet],
    ];
    return has.flatMap(([w, yes]) => (yes ? [w] : [])).sort().join(" ");
  }

  /** Exactly these rows, all posted, each with exactly what the person did to it (`made` where several have the amount). */
  async end(...want: { cents: number; made?: number; work?: Work[] }[]) {
    await this.total(want.reduce((x, w) => x + w.cents, 0), "at the end");
    const left = await this.rows();
    assert.equal(left.length, want.length, "how many rows");
    for (const w of want) {
      const same = left.filter((r) => r.amountCents === -w.cents);
      const r = (w.made !== undefined && this.saysDay ? same.find((x) => x.authorizedDate === day(w.made! - this.now)) : undefined) ?? same[0];
      assert.ok(r, `a row of ${w.cents}`);
      left.splice(left.indexOf(r), 1);
      assert.notEqual(r.status, "pending");
      assert.equal(await this.workOn(r), [...(w.work ?? [])].sort().join(" "), `on the ${w.cents} of day ${w.made ?? "-"}`);
    }
  }
}

describe("the life of a charge", { skip }, () => {
  before(() => {
    stand("server-only", {});
    stand("next/cache", { revalidatePath() {} });
    stand("next/navigation", { unstable_rethrow() {} });
    stand("next/headers", { headers: async () => new Headers(), cookies: async () => ({ get() {}, set() {} }) });
    stand("@/lib/notify/jobs", { afterSyncAlerts() {} });
    stand("@/lib/ai/categorizer", { async reviewWithAiAfterSync() {} });
    globalThis.fetch = async () => {
      throw new Error("no network in these tests");
    };
    ({ db } = load("@/lib/db") as typeof import("@/lib/db"));
    s = load("@/lib/db/schema") as S;
    access = load("@/lib/auth/access") as typeof access;
    stand("@/lib/auth/dal", { ...access, requireSession: async () => access.systemAuthFor(me), getHousehold: async () => house });
    A = load("@/lib/actions/accounts") as typeof A;
    Tr = load("@/lib/actions/transactions") as typeof Tr;
    demo = (load("@/lib/providers/demo") as typeof import("@/lib/providers/demo")).demoAdapter;
    ({ runConnectionSync } = load("@/lib/providers/sync-engine") as typeof import("@/lib/providers/sync-engine"));
    const dates = load("@/lib/dates") as typeof import("@/lib/dates");
    day = (n) => dates.addDays(dates.todayISO("UTC"), n);
  });
  after(async () => {
    await (globalThis as unknown as { __wyvernSql?: { end(o: object): Promise<void> } }).__wyvernSql?.end({ timeout: 5 });
  });

  /** In a household of its own, deleted afterwards. */
  async function household(fn: () => Promise<void>) {
    [house] = await db.insert(s.households).values({ name: "Test charges household", timezone: "UTC" }).returning();
    try {
      const [u] = await db.insert(s.users).values({ householdId: house.id, role: "owner", email: `${randomUUID()}@example.test`, displayName: "Ann" }).returning();
      me = access.toSessionUser(u);
      await fn();
    } finally {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('dm.lock', 'off', true)`);
        await tx.delete(s.households).where(eq(s.households.id, house.id));
      });
    }
  }

  let made = 0;
  const mine = () => made++ % parts === part;

  /** One case, with each account kept in turn, and with and without the day a posted charge was made. */
  function life(name: string, styles: Style[], run: (t: Life) => Promise<void>, { apart = false, days = [true, false] }: { apart?: boolean; days?: boolean[] } = {}) {
    if (!mine()) return;
    test(`[${styles.join(" + ")}] ${name}`, async () => {
      for (const kept of styles.length > 1 ? [0, 1] : [0]) {
        for (const saysDay of days) {
          await household(async () => {
            const feeds: Account[] = [];
            for (const [i, style] of styles.entries()) feeds.push(await card(`Feed ${i} ${style}`));
            if (feeds.length > 1 && !apart) await merge(feeds[kept], ...feeds.filter((_, i) => i !== kept));
            const [group] = await db.insert(s.categoryGroups).values({ householdId: house.id, name: "Test", kind: "variable" }).returning();
            const [category] = await db.insert(s.categories).values({ householdId: house.id, groupId: group.id, name: "Mine" }).returning();
            try {
              await run(new Life(feeds, styles, feeds[kept], saysDay, category.id));
            } catch (e) {
              (e as Error).message = `feed ${kept} kept, ${saysDay ? "with" : "without"} the day it was made: ${(e as Error).message}`;
              throw e;
            }
          });
        }
      }
    });
  }

  // ---- one feed --------------------------------------------------------------------------------

  for (const style of ["lists", "names"] as const) {
    for (const [what, cents, work] of [["the same", 1000, ALL], ["a tip more, its split keeping its shares", 1200, SPLIT]] as const) {
      life(`posts under a new id for ${what}`, [style], async (t) => {
        await t.lists(0, pending("p", 1000, 0));
        await t.work(1000, 0, ...work);
        await t.at(1);
        await t.lists(0, posted("q", cents, 0, 1, { replaces: "p" }));
        await t.end({ cents, work: [...work] });
      });
    }
  }

  life("a hold that is cancelled goes, and what a person gave it lands on nothing else", ["lists"], async (t) => {
    const books = posted("x", 300, -1, 0, { name: "Oak Books" });
    await t.lists(0, pending("p", 1000, 0), pending("n", 2000, 0, "Harbor Hotel"), books);
    await t.work(2000, 0, "note");
    await t.at(1);
    await t.lists(0, books);
    await t.total(2300, "the noted one waits for its posted row");
    await t.at(12);
    await t.lists(0, books);
    await t.end({ cents: 300 });
  });

  life("nothing is listed for a day between pending and posted", ["lists"], async (t) => {
    await t.lists(0, pending("p", 1000, 0));
    await t.work(1000, 0, ...ALL);
    await t.at(1);
    await t.lists(0);
    await t.total(1000);
    await t.at(2);
    await t.lists(0, posted("q", 1200, 0, 2));
    await t.end({ cents: 1200, work: ALL });
  });

  for (const cents of [1000, 1200]) {
    life(`the pending and the posted one (${cents}) are listed side by side for a day`, ["lists"], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await t.work(1000, 0, "note", "transfer");
      await t.at(1);
      await t.lists(0, pending("p", 1000, 0), posted("q", cents, 0, 1));
      await t.at(2);
      await t.lists(0, posted("q", cents, 0, 1));
      await t.end({ cents, work: ["note", "transfer"] });
    });
  }

  life("'not a transfer', said while pending, holds for the posted row", ["lists"], async (t) => {
    await t.lists(0, pending("p", 1000, 0));
    await ok(Tr.setTransferAction({ id: (await t.rows())[0].id, isTransfer: false }));
    await t.at(1);
    await t.lists(0, pending("p", 1000, 0), posted("q", 1000, 0, 1));
    await t.at(2);
    await t.lists(0, posted("q", 1000, 0, 1));
    const [row] = await t.rows();
    assert.deepEqual([row.isTransfer, row.transferUserSet], [false, true]);
    await t.end({ cents: 1000 });
  });

  for (const second of [true, false]) {
    life(`two visits, both tipped, posting a day apart: the ${second ? "second" : "first"} one was worked on`, ["lists"], async (t) => {
      await t.lists(0, pending("p1", 500, 0));
      if (!second) await t.work(500, 0, ...ALL);
      await t.at(1);
      await t.lists(0, pending("p1", 500, 0), pending("p2", 700, 1));
      if (second) await t.work(700, 1, ...ALL);
      await t.at(2);
      await t.lists(0, posted("q1", 600, 0, 2), pending("p2", 700, 1));
      await t.total(1300);
      await t.at(3);
      await t.lists(0, posted("q1", 600, 0, 2), posted("q2", 850, 1, 3));
      await t.end({ cents: 600, work: second ? [] : ALL }, { cents: 850, work: second ? ALL : [] });
    });
  }

  life("two visits on one day, both tipped, post together", ["lists"], async (t) => {
    await t.lists(0, pending("p1", 500, 0), pending("p2", 700, 0));
    await t.work(700, 0, ...ALL);
    await t.at(2);
    await t.lists(0, posted("q2", 850, 0, 2), posted("q1", 600, 0, 2));
    await t.end({ cents: 600 }, { cents: 850, work: ALL });
  });

  life("a coffee of one price every day: the second day's was worked on", ["lists"], async (t) => {
    await t.lists(0, pending("p1", 500, 0));
    await t.at(1);
    await t.lists(0, pending("p1", 500, 0), pending("p2", 500, 1));
    await t.work(500, 1, ...ALL);
    await t.at(2);
    await t.lists(0, posted("q1", 500, 0, 1), pending("p2", 500, 1), pending("p3", 500, 2));
    await t.total(1500);
    await t.at(3);
    await t.lists(0, posted("q1", 500, 0, 1), pending("p3", 500, 2));
    await t.total(1500, "the second one is gone for a day");
    await t.at(4);
    await t.lists(0, posted("q1", 500, 0, 1), posted("q2", 500, 1, 3), posted("q3", 500, 2, 4));
    await t.end({ cents: 500, made: 0 }, { cents: 500, made: 1, work: ALL }, { cents: 500, made: 2 });
  });

  life("a hold and a purchase of one amount: the hold is dropped", ["lists"], async (t) => {
    const hotel = "Harbor Hotel";
    await t.lists(0, pending("hold", 5000, 0, hotel), pending("buy", 5000, 1, hotel));
    await t.at(1);
    await t.work(5000, 1, ...ALL);
    await t.lists(0, pending("hold", 5000, 0, hotel), posted("q", 5000, 1, 1, { name: hotel }));
    await t.total(10000);
    await t.at(2);
    await t.lists(0, posted("q", 5000, 1, 1, { name: hotel }));
    await t.end({ cents: 5000, work: ALL });
  });

  life("a pump's $1 hold becomes what was filled", ["lists"], async (t) => {
    await t.lists(0, pending("p", 100, 0, "Gas Stop"));
    await t.work(100, 0, "note", "category");
    await t.at(2);
    await t.lists(0, posted("q", 4312, 0, 2, { name: "Gas Stop" }));
    await t.end({ cents: 4312, work: ["note", "category"] });
  });

  life("the pending charge gets another id each day", ["lists"], async (t) => {
    await t.lists(0, pending("p", 1000, 0));
    await t.work(1000, 0, ...ALL);
    await t.at(1);
    await t.lists(0, pending("p-b", 1000, 0));
    await t.total(1000);
    await t.at(2);
    await t.lists(0, posted("q", 1000, 0, 2), posted("back", -1000, 1, 2));
    await t.end({ cents: 1000, work: ALL }, { cents: -1000 });
  });

  life("posts under the id it had while pending", ["lists"], async (t) => {
    await t.lists(0, pending("p", 1000, 0));
    await t.work(1000, 0, ...SPLIT);
    for (const n of [1, 2]) {
      await t.at(n);
      await t.lists(0, posted("p", 1200, 0, 1));
    }
    await t.end({ cents: 1200, work: SPLIT });
  });

  life("a visit that was never pending is not what a later one becomes", ["lists"], async (t) => {
    await t.lists(0, pending("p", 700, 1));
    await t.work(700, 1, ...ALL);
    await t.at(2);
    await t.lists(0, posted("x", 600, 0, 2), pending("p", 700, 1));
    await t.at(3);
    await t.lists(0, posted("x", 600, 0, 2), posted("q", 850, 1, 3));
    await t.end({ cents: 600 }, { cents: 850, work: ALL });
  }, { days: [true] });

  // ---- two feeds of one account ------------------------------------------------------------------

  for (const [f, g] of [["lists", "posted"], ["lists", "lists"], ["lists", "names"], ["names", "posted"], ["names", "names"]] as [Style, Style][]) {
    const by = { replaces: "p" };
    /** The other feed has it pending too, if it knows such charges. */
    const alsoPending = async (t: Life, cents = 1000) => {
      if (g !== "posted") await t.lists(1, pending("op", cents, 0));
    };
    const again = async (t: Life, q: Said, o: Said) => {
      if (f === "lists") await t.lists(0, q);
      if (g !== "names") await t.lists(1, o);
    };

    for (const [what, cents, work, gap] of [["the same", 1000, ALL, 1], ["the same, split", 1000, SPLIT, 1], ["a tip more", 1200, ALL, 1], ["a tip more, split", 1200, SPLIT, 1], ["the same, five days later", 1000, ALL, 5]] as const) {
      for (const otherFirst of [false, true]) {
        life(`posts for ${what}, ${otherFirst ? "the other feed" : "its own feed"} first`, [f, g], async (t) => {
          await t.lists(0, pending("p", 1000, 0));
          await alsoPending(t);
          await t.work(1000, 0, ...work);
          const [q, o] = [posted("q", cents, 0, gap, by), posted("o", cents, 0, gap, { replaces: "op" })];
          await t.at(gap);
          await (otherFirst ? t.lists(1, o) : t.lists(0, q));
          // With a tip, a feed that never had it pending can't know yet that it is the same charge.
          if (cents === 1000 && gap === 1) await t.total(1000);
          await t.at(gap + 1);
          await (otherFirst ? t.lists(0, q) : t.lists(1, o));
          await t.total(cents, "both have it posted");
          await t.at(gap + 2);
          await again(t, q, o);
          await t.end({ cents, work: [...work] });
        });
      }
    }

    life("posted by the other feed, locked in a statement, then posted by its own", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await alsoPending(t);
      await t.at(1);
      await t.lists(1, posted("o", 1000, 0, 1, { replaces: "op" }));
      await t.work(1000, 0, "note", "locked");
      await t.at(2);
      await t.lists(0, posted("q", 1000, 0, 2, by));
      await t.end({ cents: 1000, work: ["note", "locked"] });
    });

    life("a coffee of one price three days running, the other feed a day behind", [f, g], async (t) => {
      const [q, o] = [1, 2, 3].reduce<[Said[], Said[]]>(
        ([x, y], n) => [[...x, posted(`q${n}`, 500, n - 1, n, { replaces: `p${n}` })], [...y, posted(`o${n}`, 500, n - 1, n)]], [[], []]);
      /** A feed that names what is new lists only that. */
      const says = (style: Style, old: Said[], now: Said[]) => (style === "names" ? now : [...old, ...now]);
      await t.lists(0, pending("p1", 500, 0));
      await t.at(1);
      await t.lists(0, ...says(f, [pending("p1", 500, 0)], [pending("p2", 500, 1)]));
      await t.work(500, 1, ...ALL);
      await t.at(2);
      await t.lists(0, ...says(f, [pending("p2", 500, 1)], [q[0], pending("p3", 500, 2)]));
      await t.lists(1, o[0]);
      await t.total(1500);
      await t.at(3);
      await t.lists(0, ...says(f, [q[0], pending("p3", 500, 2)], [q[1]]));
      await t.lists(1, ...says(g, [o[0]], [o[1]]));
      await t.total(1500);
      await t.at(4);
      await t.lists(1, ...says(g, [o[0], o[1]], [o[2]]));
      await t.lists(0, ...says(f, [q[0], q[1]], [q[2]]));
      await t.end({ cents: 500, made: 0 }, { cents: 500, made: 1, work: ALL }, { cents: 500, made: 2 });
    });

    life("a tip, and another visit the next day for exactly the tipped amount", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await t.work(1000, 0, ...ALL);
      await t.at(2);
      await t.lists(1, posted("o1", 1200, 0, 1), posted("o2", 1200, 1, 2));
      await t.lists(0, posted("q1", 1200, 0, 1, by), posted("q2", 1200, 1, 2));
      await t.end({ cents: 1200, made: 0, work: ALL }, { cents: 1200, made: 1 });
    });

    life("the other feed has an older visit of the tipped amount that this one never listed", [f, g], async (t) => {
      const old = posted("o0", 1200, -2, -1);
      await t.lists(1, old);
      await t.lists(0, pending("p", 1000, 0));
      await t.work(1000, 0, ...ALL);
      await t.at(1);
      await t.lists(0, posted("q", 1200, 0, 1, by));
      await t.total(2400, "two visits");
      await t.at(2);
      await t.lists(1, ...(g === "names" ? [] : [old]), posted("o1", 1200, 0, 1));
      await t.end({ cents: 1200, made: -2 }, { cents: 1200, made: 0, work: ALL });
    }, { days: [true] });

    life("after the other feed posted it, its own feed posts another visit first", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await t.work(1000, 0, ...ALL);
      await t.at(1);
      await t.lists(1, posted("o", 1000, 0, 1));
      await t.at(2);
      await t.lists(0, ...(f === "names" ? [pending("p", 1000, 0)] : []), posted("x", 700, 1, 2));
      await t.total(1700, "both visits");
      await t.at(3);
      await t.lists(0, ...(f === "names" ? [] : [posted("x", 700, 1, 2)]), posted("q", 1000, 0, 3, by));
      await t.at(4);
      await t.lists(1, ...(g === "names" ? [] : [posted("o", 1000, 0, 1)]), posted("ox", 700, 1, 2));
      await t.end({ cents: 1000, work: ALL }, { cents: 700 });
    });

    life("marked as a transfer while pending, posted by the other feed first with a fee", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await t.work(1000, 0, "note", "transfer");
      await t.at(1);
      await t.lists(1, posted("o", 1200, 0, 1));
      await t.at(2);
      await t.lists(0, posted("q", 1200, 0, 2, by));
      await t.end({ cents: 1200, work: ["note", "transfer"] });
    });

    life("its own feed drops the hold that the other one has posted", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await alsoPending(t);
      await t.at(1);
      await t.lists(1, posted("o", 1000, 0, 1, { replaces: "op" }));
      await t.drops(0, "p");
      await t.end({ cents: 1000 });
    });

    for (const cents of [1000, 1200]) {
      life(`taken apart while one has it posted (${cents}) and the other pending: each has its own`, [f, g], async (t) => {
        const has = async (feed: number) => (await rowsOf(t.feeds[feed])).map((r) => `${-r.amountCents} ${r.status}`);
        await t.lists(0, pending("p", 1000, 0));
        await t.work(1000, 0, "note");
        await t.at(1);
        await t.lists(1, posted("o", cents, 0, 1));
        await unmerge(t.other());
        assert.deepEqual([await has(0), await has(1)], [["1000 pending"], [`${cents} posted`]]);
        await t.at(2);
        await t.lists(0, posted("q", cents, 0, 1, by));
        assert.deepEqual([await has(0), await has(1)], [[`${cents} posted`], [`${cents} posted`]]);
        await merge(t.kept, t.other());
        await t.end({ cents, work: ["note"] });
      });
    }

    life("taken apart while one has it pending, which that bank then drops", [f, g], async (t) => {
      await t.lists(0, pending("p", 1000, 0));
      await t.at(1);
      await t.lists(1, posted("o", 1000, 0, 1));
      await unmerge(t.other());
      await t.drops(0, "p");
      assert.deepEqual([(await rowsOf(t.feeds[0])).length, (await rowsOf(t.feeds[1])).length], [0, 1]);
    });

    for (const has of ["pending", "posted"] as const) {
      life(`merged while its own feed has it ${has} and the other one the other way round`, has === "pending" ? [f, "posted"] : ["posted", f], async (t) => {
        const [p, o] = has === "pending" ? [0, 1] : [1, 0];
        await t.lists(p, pending("p", 1000, 0));
        await t.at(1);
        await t.lists(o, posted("o", 1000, 0, 1));
        await merge(t.kept, t.other());
        await t.work(1000, 0, ...ALL);
        await t.total(1000, "merged");
        await t.at(2);
        await t.lists(p, posted("q", 1000, 0, 1, by));
        await t.lists(o, posted("o", 1000, 0, 1));
        await t.end({ cents: 1000, work: ALL });
      }, { apart: true });
    }
  }

  for (const g of ["posted", "lists"] as const) {
    const alsoPending = async (t: Life) => {
      if (g !== "posted") await t.lists(1, pending("op", 1000, 0));
    };
    for (const cents of [1000, 1200]) {
      for (const otherFirst of [true, false]) {
        life(`posts under the id it had while pending (${cents}), ${otherFirst ? "the other feed" : "its own feed"} first`, ["lists", g], async (t) => {
          const both = [() => t.lists(0, posted("p", cents, 0, 1)), () => t.lists(1, posted("o", cents, 0, 1))];
          if (otherFirst) both.reverse();
          await t.lists(0, pending("p", 1000, 0));
          await alsoPending(t);
          await t.work(1000, 0, ...ALL);
          await t.at(1);
          await both[0]();
          await t.at(2);
          await both[1]();
          await t.total(cents);
          await t.at(3);
          for (const says of both) await says();
          await t.end({ cents, work: ALL });
        });

        life(`listed pending and posted (${cents}) side by side for a day, the other feed ${otherFirst ? "before" : "after"}`, ["lists", g], async (t) => {
          const [q, o] = [posted("q", cents, 0, 1), posted("o", cents, 0, 1)];
          await t.lists(0, pending("p", 1000, 0));
          await alsoPending(t);
          await t.work(1000, 0, ...ALL);
          await t.at(1);
          if (otherFirst) await t.lists(1, o);
          await t.lists(0, pending("p", 1000, 0), q);
          if (!otherFirst) await t.lists(1, o);
          for (const n of [2, 3]) {
            await t.at(n);
            await t.lists(0, q);
            await t.lists(1, o);
          }
          await t.end({ cents, work: ALL });
        });
      }
    }
  }

  for (const cents of [1000, 1200]) {
    life(`three feeds: two have it pending, and they post it (${cents}) one after the other`, ["lists", "lists", "posted"], async (t) => {
      const says = [posted("q", cents, 0, 1), posted("o", cents, 0, 1), posted("c", cents, 0, 1)];
      await t.lists(0, pending("p", 1000, 0));
      await t.lists(1, pending("op", 1000, 0));
      await t.work(1000, 0, ...ALL);
      for (const [n, feed] of [[1, 2], [2, 1], [3, 0], [4, 2], [4, 1]]) {
        await t.at(n);
        await t.lists(feed, says[feed]);
        if (n >= 3) await t.total(cents);
      }
      await t.end({ cents, work: ALL });
    });
  }

  for (const second of ["lists", "names"] as const) {
    life("a tipped visit the other feed had posted first, then another tipped visit to the same shop", ["lists", second], async (t) => {
      const [q1, o1] = [posted("q1", 1200, 0, 1), posted("o1", 1200, 0, 1)];
      await t.lists(0, pending("p1", 1000, 0));
      await t.at(1);
      await t.lists(1, o1);
      await t.lists(0, pending("p1", 1000, 0), pending("p2", 1500, 1));
      await t.at(2);
      await t.lists(0, q1, pending("p2", 1500, 1));
      await t.lists(1, o1, pending("s2", 1500, 1));
      await t.at(5);
      await t.lists(1, o1, posted("o2", 1700, 1, 4, { replaces: "s2" }));
      await t.at(6);
      await t.lists(0, q1, posted("q2", 1700, 1, 5));
      await t.end({ cents: 1200 }, { cents: 1700 });
    });
  }

  life("two purchases of one amount at different shops a day apart, each feed missed one", ["lists", "posted"], async (t) => {
    await t.lists(0, posted("q", 3000, 0, 1, { name: "Oak Books" }));
    await t.lists(1, posted("o", 3000, 1, 2, { name: "Harbor Hotel" }));
    await t.end({ cents: 3000 }, { cents: 3000 });
  });

  // ---- made-up lives of a merged account, the truth known -------------------------------------------

  const SHOPS = [["Corner Coffee", "SQ *CORNER COFFEE CO"], ["Harbor Grill", "HARBOR GRILL 0231"], ["Oak Books", "OAK BOOKS LLC"], ["Fuel Stop", "FUEL STOP 88"]];
  const KINDS: { styles: [Style, Style]; tips?: boolean; notes?: boolean }[] = (
    [["posted", "lists"], ["names", "lists"], ["lists", "lists"], ["posted", "names"], ["names", "names"]] as [Style, Style][]
  ).flatMap((styles) => [{ styles }, { styles, tips: true, notes: true }]);
  /** The same numbers for the same seed (mulberry32). */
  const dice = (seed: number) => (n: number) => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };

  for (const { styles, tips, notes } of KINDS) {
    for (let seed = seeds[0]; seed <= seeds[1]; seed++) {
      if (!mine()) continue;
      test(`a made-up life, ${styles.join(" + ")}${tips ? " with tips and notes" : ""}, seed ${seed}`, () =>
        household(async () => {
          const roll = dice(seed);
          const feeds = [await card("One"), await card("Two")];
          const saysDay = [roll(3) > 0, roll(3) > 0];
          const charges = Array.from({ length: 5 + roll(8) }, (_, c) => {
            const [held, from] = [100 * (1 + roll(60)) + c, 1 + roll(8)];
            const posts = from + 1 + roll(tips ? 4 : 2);
            const cents = tips && !roll(3) ? held + 10 * (1 + roll(40)) : held;
            return { c, shop: roll(SHOPS.length), held, cents, made: from, posts: [posts + roll(2), posts + roll(2)], cancelled: roll(10) ? 0 : posts, missedBy: roll(8) ? -1 : roll(2) };
          });
          const DAYS = 13;
          const state = (x: (typeof charges)[number], f: number, d: number) => {
            if (x.missedBy === f || d < x.made || (x.cancelled && d >= x.cancelled)) return null;
            if (!x.cancelled && x.posts[f] <= d) return "posted";
            return styles[f] === "posted" ? null : "pending";
          };
          const says = (f: number, d: number) =>
            charges.flatMap((x) => {
              const is = state(x, f, d);
              if (!is) return [];
              const at = (n: number) => day(n - DAYS);
              const t = { description: SHOPS[x.shop][f], currency: "USD", raw: {}, pending: is === "pending", authorizedDate: saysDay[f] ? at(x.made) : null };
              if (is === "pending") return [{ ...t, externalId: `p${x.c}`, amountCents: -x.held, date: at(x.made) }];
              return [{ ...t, externalId: `q${x.c}`, amountCents: -x.cents, date: at(Math.min(...x.posts)), ...(styles[f] === "names" ? { replacesExternalId: `p${x.c}` } : {}) }];
            });
          const last = [-1, -1];
          const visit = async (f: number, d: number) => {
            const now = says(f, d);
            if (styles[f] === "names") {
              const before = last[f] < 0 ? [] : says(f, last[f]).map((t) => t.externalId);
              await sync(feeds[f], now.filter((t) => !before.includes(t.externalId)), before.filter((id) => !now.some((t) => t.externalId === id)));
            } else await sync(feeds[f], now, [], styles[f] === "lists" ? { pendingListedFor: [feeds[f].externalId] } : {});
            last[f] = d;
          };
          const [kept, from] = [roll(2), roll(8)];
          const chargeOf = (r: Row) => Number(/[pq](\d+)$/.exec(r.externalId)![1]);
          for (let d = 0; d <= DAYS; d++) {
            if (d === from) await merge(feeds[kept], feeds[1 - kept]);
            for (const f of roll(2) ? [0, 1] : [1, 0]) if (d === DAYS || roll(4)) await visit(f, d);
            if (!notes || d < from) continue;
            for (const r of await rowsOf(feeds[kept])) if (!r.notes && !roll(8)) await ok(Tr.updateTransactionAction({ id: r.id, notes: `n${chargeOf(r)}` }));
          }
          // Every charge once, posted, at its amount; a cancelled one only while the note somebody gave it waits for its posted row.
          const rows = (await rowsOf(feeds[kept])).filter((r) => !(r.status === "pending" && r.notes && charges[chargeOf(r)].cancelled));
          const got = rows.map((r) => `${chargeOf(r)}: ${-r.amountCents} ${r.status}`).sort();
          assert.deepEqual(got, charges.filter((x) => !x.cancelled).map((x) => `${x.c}: ${x.cents} posted`).sort());
        }));
    }
  }
});
