/**
 * Database rules that need a real PostgreSQL 16 with the migrations applied: run only when DM_TEST_DATABASE_URL names a
 * scratch database (with the demo household seeded), e.g.
 *   DM_TEST_DATABASE_URL=postgres://…/scratch npx tsx --test src/lib/db/hardening.db.test.ts
 * Every test works inside a transaction it rolls back, or on a test account it deletes (saves at the same moment need
 * commits), so the database is left as it was. Never point it at real data.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import postgres from "postgres";

const url = process.env.DM_TEST_DATABASE_URL?.trim();
const skip = url ? false : "set DM_TEST_DATABASE_URL to a scratch database to run";
if (url) process.env.DATABASE_URL = url;

class Rollback extends Error {}

type Db = typeof import("@/lib/db").db;
type Tx = import("@/lib/db").Tx;
let db: Db;
let householdId: string;
let ownerId: string;
let accountIds: string[];
let categoryId: string;

/** Runs `fn` in a transaction that is always rolled back (its own errors still fail the test). */
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  await db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

const first = <T>(rows: T[]) => {
  assert.ok(rows.length, "the scratch database needs the demo household");
  return rows[0];
};

describe("database hardening rules", { skip }, () => {
  before(async () => {
    ({ db } = await import("@/lib/db"));
    const { sql } = await import("drizzle-orm");
    const h = first(await db.execute<{ id: string }>(sql`select id::text as id from households order by created_at limit 1`));
    householdId = h.id;
    ownerId = first(await db.execute<{ id: string }>(sql`select id::text as id from users where household_id = ${householdId}::uuid and role = 'owner'`)).id;
    const accts = await db.execute<{ id: string }>(sql`
      select id::text as id from accounts where household_id = ${householdId}::uuid and merged_into_id is null order by id limit 2`);
    assert.equal(accts.length, 2, "the demo household has two accounts");
    accountIds = accts.map((a) => a.id);
    categoryId = first(await db.execute<{ id: string }>(sql`
      select id::text as id from categories where household_id = ${householdId}::uuid and scope = 'family' order by id limit 1`)).id;
  });

  after(async () => {
    const g = globalThis as unknown as { __wyvernSql?: postgres.Sql };
    await g.__wyvernSql?.end({ timeout: 5 });
  });

  test("0033: split parts of several rows lock their parents in id order (no deadlock with an ordinary update)", async () => {
    const { sql } = await import("drizzle-orm");
    // Two rows stored in the opposite order to their ids: a scan of the table meets the higher id first, so a trigger
    // that locked as it scanned would take it before waiting on the lower one.
    const [pair] = await db.execute<{ low: string; high: string }>(sql`
      with c as (
        select id, ctid from transactions
        where household_id = ${householdId}::uuid and not is_split and reconciliation_id is null and amount_cents < 0)
      select a.id::text as low, b.id::text as high from c a join c b on a.id < b.id and b.ctid < a.ctid limit 1`);
    assert.ok(pair, "two rows stored out of id order");
    const { low, high } = pair;
    const a = postgres(url!, { max: 1, onnotice: () => {} });
    const b = postgres(url!, { max: 1, onnotice: () => {} });
    const watch = postgres(url!, { max: 1, onnotice: () => {} });
    try {
      await a`set lock_timeout = '10s'`;
      await b`set lock_timeout = '10s'`;
      // Table scans only, so the result doesn't rest on the planner happening to walk the primary key in id order.
      await b`set enable_indexscan = off`;
      await b`set enable_bitmapscan = off`;
      await b`set enable_tidscan = off`;
      await a`begin`;
      await b`begin`;
      // A holds the lower row as any update of it would.
      await a`select 1 from transactions where id = ${low}::uuid for no key update`;
      const before = await b`select id::text as id, version from transactions where id in (${low}::uuid, ${high}::uuid)`;
      const [{ pid }] = await b<{ pid: number }[]>`select pg_backend_pid() as pid`;
      // B adds parts to both, the higher row first: the trigger must wait on the lower row holding nothing else.
      const inserting = b`
        insert into transaction_splits (transaction_id, category_id, amount_cents, sort_order)
        values (${high}::uuid, ${categoryId}::uuid, -1, 0), (${low}::uuid, ${categoryId}::uuid, -1, 0)`.then(() => "done" as const);
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        const [w] = await watch`select wait_event_type from pg_stat_activity where pid = ${pid}`;
        waiting = w?.wait_event_type === "Lock";
        if (!waiting) await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(waiting, "B waits for A's row");
      // A can still take the higher row: B didn't lock it first.
      const got = await a`select 1 from transactions where id = ${high}::uuid for no key update nowait`;
      assert.equal(got.length, 1);
      await a`rollback`;
      assert.equal(await inserting, "done");
      const later = await b`select id::text as id, version from transactions where id in (${low}::uuid, ${high}::uuid)`;
      for (const r of before) {
        assert.equal(later.find((x) => x.id === r.id)?.version, r.version + 1, "each parent's version moved once");
      }
      await b`rollback`;
    } finally {
      await Promise.all([a.end({ timeout: 5 }), b.end({ timeout: 5 }), watch.end({ timeout: 5 })]);
    }
  });

  test("0033: adding, changing and removing split parts each move the parent's version", async () => {
    const { eq, sql } = await import("drizzle-orm");
    const { transactions, transactionSplits } = await import("@/lib/db/schema");
    await inRollback(async (tx) => {
      const [t] = await tx
        .insert(transactions)
        .values({ householdId, accountId: accountIds[0], externalId: `test:${randomUUID()}`, date: "2026-01-10", amountCents: -1000, rawDescription: "TEST", payee: "Test" })
        .returning();
      const version = async () => (await tx.select({ v: transactions.version }).from(transactions).where(eq(transactions.id, t.id)))[0].v;
      const v0 = await version();
      await tx.insert(transactionSplits).values([
        { transactionId: t.id, categoryId, amountCents: -600, sortOrder: 0 },
        { transactionId: t.id, categoryId, amountCents: -400, sortOrder: 1 },
      ]);
      const v1 = await version();
      assert.equal(v1, v0 + 1, "one insert statement, one step");
      await tx.execute(sql`update transaction_splits set amount_cents = amount_cents where transaction_id = ${t.id}::uuid`);
      assert.equal(await version(), v1 + 1);
      await tx.delete(transactionSplits).where(eq(transactionSplits.transactionId, t.id));
      assert.equal(await version(), v1 + 2);
    });
  });

  test("a carried split never lands on one side of a transfer: a person's pair stays, an automatic one is dissolved", async () => {
    const { eq, inArray } = await import("drizzle-orm");
    const { transactions, transactionSplits } = await import("@/lib/db/schema");
    const { carrySplitTo, loadSplitParts } = await import("@/lib/finance/splits");
    await inRollback(async (tx) => {
      const insert = async (accountId: string, amountCents: number, extra: Partial<typeof transactions.$inferInsert> = {}) =>
        (
          await tx
            .insert(transactions)
            .values({ householdId, accountId, externalId: `test:${randomUUID()}`, date: "2026-01-12", amountCents, rawDescription: "TEST", payee: "Test", ...extra })
            .returning()
        )[0];
      const pair = async (userSet: boolean) => {
        const out = await insert(accountIds[0], -1000);
        const inflow = await insert(accountIds[1], 1000, { isTransfer: true, transferUserSet: userSet, transferPairId: out.id });
        await tx.update(transactions).set({ isTransfer: true, transferUserSet: userSet, transferPairId: inflow.id }).where(eq(transactions.id, out.id));
        return { out, inflow };
      };
      // The pending charge's split that follows to its posted row.
      const pending = await insert(accountIds[0], -1000, { status: "pending", isSplit: true });
      await tx.insert(transactionSplits).values([
        { transactionId: pending.id, categoryId, amountCents: -600, sortOrder: 0 },
        { transactionId: pending.id, categoryId, amountCents: -400, sortOrder: 1 },
      ]);
      const parts = (await loadSplitParts(tx, [pending.id])).get(pending.id) ?? [];
      const read = async (ids: string[]) => new Map((await tx.select().from(transactions).where(inArray(transactions.id, ids))).map((r) => [r.id, r]));
      const partCount = async (id: string) => (await tx.select().from(transactionSplits).where(eq(transactionSplits.transactionId, id))).length;

      const auto = await pair(false);
      assert.equal(await carrySplitTo(tx, auto.out.id, -1000, parts, "user"), "same");
      let rows = await read([auto.out.id, auto.inflow.id]);
      assert.equal(rows.get(auto.out.id)?.isSplit, true);
      assert.equal(rows.get(auto.out.id)?.transferPairId, null);
      assert.equal(rows.get(auto.out.id)?.isTransfer, false);
      assert.equal(rows.get(auto.inflow.id)?.transferPairId, null, "the other side lets go too");
      assert.equal(rows.get(auto.inflow.id)?.isTransfer, false);
      assert.equal(await partCount(auto.out.id), 2);

      const mine = await pair(true);
      assert.equal(await carrySplitTo(tx, mine.out.id, -1000, parts, "user"), "kept-transfer");
      rows = await read([mine.out.id, mine.inflow.id]);
      assert.equal(rows.get(mine.out.id)?.isSplit, false);
      assert.equal(rows.get(mine.out.id)?.transferPairId, mine.inflow.id, "a person's pair stays");
      assert.equal(rows.get(mine.inflow.id)?.transferPairId, mine.out.id);
      assert.equal(await partCount(mine.out.id), 0);

      const plain = await insert(accountIds[0], -1000);
      assert.equal(await carrySplitTo(tx, plain.id, -1000, parts, "user"), "same");
      assert.equal(await partCount(plain.id), 2);
    });
  });

  test("an invite with a mistyped address stays unused; the right address claims it", async () => {
    const { eq } = await import("drizzle-orm");
    const { inviteTokens } = await import("@/lib/db/schema");
    const { claimInvite, inviteProblem } = await import("@/lib/auth/members");
    const { sha256Hex } = await import("@/lib/crypto");
    await inRollback(async (tx) => {
      const tokenHash = sha256Hex(`test-${randomUUID()}`);
      const email = `invitee-${randomUUID().slice(0, 8)}@example.test`;
      const [invite] = await tx
        .insert(inviteTokens)
        .values({ householdId, tokenHash, email, role: "member", createdByUserId: ownerId, expiresAt: new Date(Date.now() + 86_400_000) })
        .returning();
      assert.equal(await inviteProblem(tx, tokenHash), null);
      assert.match((await inviteProblem(tx, sha256Hex("no such link"))) ?? "", /no longer valid/);
      const typo = await claimInvite(tx, { tokenHash, email: `x${email}`, displayName: "Invitee", passwordHash: "test" });
      assert.ok("error" in typo);
      const [unused] = await tx.select().from(inviteTokens).where(eq(inviteTokens.id, invite.id));
      assert.equal(unused.usedAt, null, "the typo didn't spend the invite");
      const ok = await claimInvite(tx, { tokenHash, email, displayName: "Invitee", passwordHash: "test" });
      assert.ok("user" in ok && ok.user);
      const [used] = await tx.select().from(inviteTokens).where(eq(inviteTokens.id, invite.id));
      assert.ok(used.usedAt);
      assert.equal(used.usedByUserId, ok.user.id);
      const again = await claimInvite(tx, { tokenHash, email, displayName: "Invitee", passwordHash: "test" });
      assert.ok("error" in again, "an invite works once");
      assert.match((await inviteProblem(tx, tokenHash)) ?? "", /no longer valid/);
    });
  });

  test("restore: a JSON reference to another household's row is refused, a dangling one is left alone", async () => {
    const { categories, categoryGroups, households, importBatches, rules } = await import("@/lib/db/schema");
    const { checkJsonReferencesStayInside } = await import("@/lib/backup/household");
    const { BackupFormatError } = await import("@/lib/backup/format");
    await inRollback(async (tx) => {
      const [other] = await tx.insert(households).values({ name: "Test other household" }).returning();
      const [group] = await tx.insert(categoryGroups).values({ householdId: other.id, name: "Test", kind: "variable" }).returning();
      const [foreign] = await tx.insert(categories).values({ householdId: other.id, groupId: group.id, name: "Test" }).returning();

      // Dangling ids (an account deleted since) are fine.
      await tx.insert(importBatches).values({ householdId, userId: ownerId, kind: "csv", details: { accountIds: [randomUUID()] } });
      await checkJsonReferencesStayInside(tx, householdId);

      await tx.insert(rules).values({
        householdId,
        name: "Test split",
        conditions: {},
        actions: { split: { mode: "percent", parts: [{ categoryId, bps: 5000 }, { categoryId: foreign.id, bps: 5000 }] } },
      });
      await assert.rejects(checkJsonReferencesStayInside(tx, householdId), BackupFormatError);
    });
    await inRollback(async (tx) => {
      const [other] = await tx.insert(households).values({ name: "Test other household" }).returning();
      const [group] = await tx.insert(categoryGroups).values({ householdId: other.id, name: "Test", kind: "variable" }).returning();
      const [foreign] = await tx.insert(categories).values({ householdId: other.id, groupId: group.id, name: "Test" }).returning();
      await tx.insert(importBatches).values({ householdId, userId: ownerId, kind: "csv", details: { confirmed: [{ id: randomUUID(), categoryId: foreign.id }] } });
      await assert.rejects(checkJsonReferencesStayInside(tx, householdId), BackupFormatError);
    });
  });

  /** Runs `fn` with a committed manual investment account, deleted afterwards with its holdings and balances. */
  async function withInvestmentAccount(fn: (accountId: string) => Promise<void>) {
    const { eq } = await import("drizzle-orm");
    const { accounts, connections } = await import("@/lib/db/schema");
    const conn = await db.query.connections.findFirst({ where: eq(connections.provider, "manual") });
    assert.ok(conn, "the demo household has manual accounts");
    const [account] = await db
      .insert(accounts)
      .values({
        householdId: conn.householdId,
        connectionId: conn.id,
        provider: "manual",
        externalId: `test:${randomUUID()}`,
        createdByUserId: ownerId,
        name: "Test lots",
        accountClass: "investment",
      })
      .returning();
    try {
      await fn(account.id);
    } finally {
      await db.delete(accounts).where(eq(accounts.id, account.id));
    }
  }

  const testLot = (quantity: string) => ({ id: randomUUID(), date: "2026-01-05", quantity: `${quantity}.000000`, costPerShare: "2.500000" });

  test("tax lots saved at the same moment are all kept, a delete among them takes only its own", async () => {
    const { eq } = await import("drizzle-orm");
    const { accounts, holdings } = await import("@/lib/db/schema");
    const { addLot, changeLots } = await import("@/lib/finance/lots");
    const { readLots } = await import("@/lib/finance/investments");
    await withInvestmentAccount(async (accountId) => {
      const ticker = "ZZTEST.LOTS";
      const add = (lot: ReturnType<typeof testLot>) =>
        db.transaction((tx) => addLot(tx, { accountId, ticker, name: null, securityType: "other", lot }));
      const remove = (holdingId: string, lotId: string) =>
        db.transaction((tx) =>
          changeLots(tx, { id: holdingId, accountId }, ({ lots, metadata }) =>
            lots.some((l) => l.id === lotId) ? { lots: lots.filter((l) => l.id !== lotId), metadata } : "gone",
          ),
        );
      const read = async () => {
        const rows = await db.select().from(holdings).where(eq(holdings.accountId, accountId));
        const [a] = await db.select({ balance: accounts.currentBalanceCents }).from(accounts).where(eq(accounts.id, accountId));
        return { rows, balance: a.balance, ids: rows.flatMap((r) => readLots(r.metadata).map((l) => l.id)).sort() };
      };

      // The first lot creates the holding, so the very first saves race for that too.
      const first = ["1", "2", "3", "4"].map(testLot);
      await Promise.all(first.map(add));
      let now = await read();
      assert.equal(now.rows.length, 1, "one holding");
      assert.deepEqual(now.ids, first.map((l) => l.id).sort());
      assert.equal(now.rows[0].quantity, "10.000000");
      assert.equal(now.rows[0].costBasisCents, 2500);
      assert.equal(now.balance, now.rows[0].marketValueCents);

      const holdingId = now.rows[0].id;
      const more = testLot("5");
      const answers = await Promise.all([remove(holdingId, first[0].id), add(more), remove(holdingId, first[1].id), remove(holdingId, first[1].id)]);
      assert.deepEqual([answers[0], ...[answers[2], answers[3]].sort()], [null, "gone", null], "a lot is deleted once");
      now = await read();
      assert.deepEqual(now.ids, [first[2].id, first[3].id, more.id].sort());
      assert.equal(now.rows[0].quantity, "12.000000");

      // The last lots take the holding with them.
      await Promise.all(now.ids.map((id) => remove(holdingId, id)));
      now = await read();
      assert.equal(now.rows.length, 0);
      assert.equal(now.balance, 0);
      assert.equal(await remove(holdingId, more.id), "That holding no longer exists.");
    });
  });

  test("a quote refresh values a lot saved meanwhile at its new share count", async () => {
    const { eq, sql } = await import("drizzle-orm");
    const { accounts, holdings, securityPrices } = await import("@/lib/db/schema");
    const { addLot } = await import("@/lib/finance/lots");
    const { revalueManualHoldings } = await import("@/lib/market/quotes");
    const ticker = "ZZTESTQ";
    try {
      await withInvestmentAccount(async (accountId) => {
        const add = (tx: Tx, quantity: string) => addLot(tx, { accountId, ticker, name: null, securityType: "equity", lot: testLot(quantity) });
        await db.transaction((tx) => add(tx, "10"));
        await db.insert(securityPrices).values({ ticker, price: "3.000000", fetchedAt: new Date() });
        let refreshing: Promise<void> | undefined;
        await db.transaction(async (tx) => {
          await add(tx, "7");
          refreshing = revalueManualHoldings([ticker]);
          // The refresh has read its quotes and waits for this account before it reads the shares.
          for (let i = 0; ; i++) {
            const [w] = await db.execute<{ n: number }>(sql`
              select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock' and query like 'select 1 from accounts%'`);
            if (w.n) break;
            assert.ok(i < 100, "the refresh waits for the lot being saved");
            await new Promise((r) => setTimeout(r, 50));
          }
        });
        await refreshing;
        const [h] = await db.select().from(holdings).where(eq(holdings.accountId, accountId));
        const [a] = await db.select({ balance: accounts.currentBalanceCents }).from(accounts).where(eq(accounts.id, accountId));
        assert.equal(h.quantity, "17.000000");
        assert.equal(h.marketValueCents, 5100);
        assert.equal(a.balance, 5100);
      });
    } finally {
      await db.delete(securityPrices).where(eq(securityPrices.ticker, ticker));
    }
  });

  test("after a sync the AI sees the new rows of shared accounts, another bank's that arrive meanwhile included", async (t) => {
    const { eq, sql } = await import("drizzle-orm");
    const { accounts, aiSettings, categories, categoryGroups, connections, households, transactions, transferReviews, users } = await import("@/lib/db/schema");
    const { reviewWithAiAfterSync } = await import("@/lib/ai/categorizer");
    const failed = t.mock.method(console, "error", () => undefined);

    // A stand-in for the AI endpoint: says yes to everything and keeps what it was sent.
    const asked: { kind: "pairs" | "singles" | "categories"; rows: string }[] = [];
    let whilePairs: (() => Promise<void>) | null = null;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", async () => {
        const [system, user] = (JSON.parse(body) as { messages: { content: string }[] }).messages.map((m) => m.content);
        const kind = system.startsWith("You categorize") ? "categories" : system.includes("possible transfers") ? "pairs" : "singles";
        asked.push({ kind, rows: user });
        if (kind === "pairs") {
          const arrive = whilePairs;
          whilePairs = null;
          await arrive?.();
        }
        const results = user.split("\n").map((_, i) => (kind === "categories" ? { i, category: "Test food" } : kind === "pairs" ? { i, same: true } : { i, transfer: true }));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

    const [house] = await db.insert(households).values({ name: "Test AI household" }).returning();
    const h = house.id;
    try {
      const [person] = await db.insert(users).values({ householdId: h, email: `ai-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await db.insert(connections).values({ householdId: h, userId: person.id, provider: "manual", displayName: "Test" }).returning();
      const [checking, card, own] = await db
        .insert(accounts)
        .values(
          ([["checking", "shared"], ["credit_card", "shared"], ["savings", "personal"]] as const).map(([accountClass, visibility]) => ({
            householdId: h, connectionId: conn.id, provider: "manual" as const, externalId: randomUUID(), createdByUserId: person.id, name: "SECRET NAME", accountClass, visibility,
          })),
        )
        .returning();
      const [group] = await db.insert(categoryGroups).values({ householdId: h, name: "Test", kind: "variable" }).returning();
      const [food] = await db.insert(categories).values({ householdId: h, groupId: group.id, name: "Test food" }).returning();
      const [ai] = await db
        .insert(aiSettings)
        .values({ householdId: h, enabled: true, autoCategorize: true, model: "test", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` })
        .returning();
      assert.equal(house.transferAiAuto, true, "on unless someone turns it off");

      const since = new Date(Date.now() - 60_000);
      const add = async (accountId: string, date: string, amountCents: number, rawDescription: string, createdAt = new Date()) =>
        (
          await db
            .insert(transactions)
            .values({ householdId: h, accountId, externalId: randomUUID(), date, amountCents, rawDescription, payee: "Test", needsReview: true, createdAt })
            .returning()
        )[0].id;
      const verdictOf = async (id: string) =>
        (await db.select().from(transferReviews).where(eq(transferReviews.transactionId, id))).map((r) => [r.partnerId, r.verdict]);
      const old = new Date(Date.now() - 3 * 86_400_000);

      const oldOut = await add(checking.id, "2026-01-02", -700, "OLD CARD PAYMENT", old);
      await add(card.id, "2026-01-08", 700, "OLD PAYMENT RECEIVED", old);
      const oldFood = await add(checking.id, "2026-01-03", -300, "OLD CORNER SHOP", old);
      // Its other side came with an earlier sync: one new side is enough.
      const out = await add(checking.id, "2026-01-05", -12_345, "CARD PAYMENT", old);
      const inflow = await add(card.id, "2026-01-11", 12_345, "PAYMENT RECEIVED");
      const shop = await add(checking.id, "2026-01-12", -450, "CORNER SHOP");
      const lone = await add(checking.id, "2026-01-12", -9_900, "ONLINE TRANSFER TO SAVINGS");
      await add(own.id, "2026-01-12", 9_900, "PRIVATE TRANSFER");

      // While the model answers about the pairs already read, a second bank's sync brings the card's side of another payment.
      const laterOut = await add(checking.id, "2026-01-06", -5_000, "LATER CARD PAYMENT", old);
      let laterIn = "";
      whilePairs = async () => {
        laterIn = await add(card.id, "2026-01-13", 5_000, "LATER PAYMENT RECEIVED");
        await reviewWithAiAfterSync(h, new Date(Date.now() - 1_000));
      };
      await reviewWithAiAfterSync(h, since);

      assert.equal(failed.mock.callCount(), 0, "nothing failed");
      assert.deepEqual(await verdictOf(out), [[inflow, "ai_match"]]);
      assert.deepEqual(await verdictOf(lone), [[null, "ai_transfer"]]);
      assert.deepEqual(await verdictOf(laterOut), [[laterIn, "ai_match"]], "the second bank's rows get their turn");
      assert.deepEqual(await verdictOf(oldOut), [], "earlier rows are left for the button");
      const cat = async (id: string) => (await db.select().from(transactions).where(eq(transactions.id, id)))[0];
      assert.equal((await cat(shop)).categoryId, food.id);
      assert.equal((await cat(shop)).needsReview, true, "still a suggestion");
      assert.equal((await cat(oldFood)).categoryId, null);
      const [linked] = await db.execute<{ n: number }>(sql`select count(*)::int as n from transactions where household_id = ${h}::uuid and (is_transfer or transfer_pair_id is not null)`);
      assert.equal(linked.n, 0, "verdicts are hints: nothing is linked");
      const sent = asked.map((a) => a.rows).join("\n");
      assert.ok(!/OLD|PRIVATE|SECRET/.test(sent), "no earlier rows, personal accounts or account names");

      // Switched off: nothing leaves.
      asked.length = 0;
      await db.update(households).set({ transferAiAuto: false }).where(eq(households.id, h));
      await db.update(aiSettings).set({ autoCategorize: false }).where(eq(aiSettings.householdId, ai.householdId));
      await reviewWithAiAfterSync(h, new Date(0));
      assert.equal(asked.length, 0);
    } finally {
      server.close();
      await db.delete(accounts).where(eq(accounts.householdId, h));
      await db.delete(households).where(eq(households.id, h));
    }
  });

  test("a statement email's balance lands on its closing day: what was bought before the email came is on top of it", async () => {
    const { eq, sql } = await import("drizzle-orm");
    const { accountBalanceSnapshots, accountMembers, accounts, connections, emailCards, emailLinks, households, importBatches, transactions, users } = await import("@/lib/db/schema");
    const { checkEmailInbox } = await import("@/lib/email/ingest");
    const [house] = await db.insert(households).values({ name: "Test alerts household" }).returning();
    const h = house.id;
    try {
      const [person] = await db.insert(users).values({ householdId: h, email: `alerts-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await db.insert(connections).values({ householdId: h, userId: person.id, provider: "manual", displayName: "Test" }).returning();
      const own = { householdId: h, userId: person.id };
      const [card] = await db
        .insert(accounts)
        .values({ householdId: h, connectionId: conn.id, provider: "manual", externalId: randomUUID(), createdByUserId: person.id, name: "Test card", accountClass: "credit_card", currentBalanceCents: -10_500 })
        .returning();
      await db.insert(accountMembers).values({ accountId: card.id, userId: person.id, accessLevel: "owner" });
      await db.insert(emailLinks).values({ ...own, host: "imap.example.test", username: "x", encryptedPassword: "x" });
      await db.insert(emailCards).values({ ...own, bank: "synchrony", last4: "0000", accountId: card.id });
      // Each night's copy of what the alerts had made of the balance by then.
      await db.insert(accountBalanceSnapshots).values(
        (["2026-03-16", "2026-03-17", "2026-03-18", "2026-03-19", "2026-03-20"] as const).map((d) => ({ accountId: card.id, snapshotDate: d, balanceCents: -10_500, source: "cron" })),
      );
      const bought = (date: string, amountCents: number) => ({ householdId: h, accountId: card.id, externalId: `email:${randomUUID()}`, date, amountCents, rawDescription: "TEST SHOP", payee: "Test shop" });
      await db.insert(transactions).values([bought("2026-03-16", -4_000), bought("2026-03-19", -2_500)]);

      let uid = 0;
      const mail = async (sent: string, due: string, balance: string) => {
        const raw = Buffer.from(
          [
            "Authentication-Results: mx.example.net; dkim=pass header.i=@servicing.synchrony.com; dmarc=pass header.from=servicing.synchrony.com",
            "From: Synchrony Bank <alerts@servicing.synchrony.com>",
            "Subject: Your Example Card monthly statement is ready to view online",
            `Message-ID: <${randomUUID()}@example.test>`,
            `Date: ${sent}`,
            "Content-Type: text/plain; charset=utf-8",
            "",
            `Account ending in 0000\r\nYour Balance: ${balance}\r\nPayment Due Date: ${due}`,
            "",
          ].join("\r\n"),
        );
        uid++;
        const messages = [{ uid, receivedAt: new Date(sent), raw }];
        const got = await checkEmailInbox(person.id, { source: { verify: async () => {}, fetchNew: async () => ({ uidValidity: "1", lastUid: uid, more: false, messages }) } });
        assert.equal(got.imported, 1);
      };
      const balances = async () => {
        const days = await db.execute<{ d: string; c: number; s: string }>(sql`
          select snapshot_date::text as d, balance_cents::int as c, source as s from account_balance_snapshots
          where account_id = ${card.id}::uuid and source <> 'derived' order by 1`);
        const [a] = await db.select({ now: accounts.currentBalanceCents }).from(accounts).where(eq(accounts.id, card.id));
        return { now: a.now, on: Object.fromEntries(days.map((r) => [r.d.slice(5), `${r.c} ${r.s}`])) };
      };

      // Sent March 20, due April 10: closed March 18 at the latest, before the $25 of the 19th.
      await mail("Fri, 20 Mar 2026 15:00:00 +0000", "04/10/2026", "$500.00");
      let b = await balances();
      assert.equal(b.now, -52_500);
      assert.deepEqual(b.on, { "03-16": "-10500 cron", "03-17": "-10500 cron", "03-18": "-50000 email", "03-19": "-52500 cron", "03-20": "-52500 cron" });

      // Two imported statements say the card closes on the 16th: April's does too.
      await db.insert(importBatches).values(
        ["2026-02-16", "2026-03-16"].map((closing) => ({ ...own, accountId: card.id, kind: "transactions", fileName: "test.pdf", details: { closing } })),
      );
      await db.insert(transactions).values([bought("2026-04-16", -1_000), bought("2026-04-17", -700)]);
      await mail("Sun, 19 Apr 2026 15:00:00 +0000", "05/11/2026", "$90.00");
      b = await balances();
      assert.equal(b.on["04-16"], "-9000 email");
      assert.equal(b.now, -9_700);
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, h));
      await db.delete(households).where(eq(households.id, h));
    }
  });

  test("removing the connection of a merged group's main account keeps what was typed on it and what points at it", async () => {
    const { and, asc, eq, sql } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    const { accountBalanceSnapshots, accounts, connections, goalAccounts, goals, holdings, holdingSnapshots, importBatches, plannedBonuses, retirementPlans, savedReports, transactions } = schema;
    const { foldAccountInto, handOverGroupsOf, promoteSource } = await import("@/lib/finance/merge");
    const { removePlanDays } = await import("@/lib/finance/plan-import");
    const { DEFAULT_CUSTOM } = await import("@/lib/finance/custom-report");
    const { DEFAULT_RATES } = await import("@/lib/finance/retirement");
    const today = "2026-04-10";
    const days = ["2026-04-01", "2026-04-02", "2026-04-03"];

    // `feedHoldings`: whether the feed that takes over reports holdings of its own.
    const removed = (feedHoldings: boolean, switchFirst: boolean) =>
      inRollback(async (tx) => {
        const [house] = await tx.insert(schema.households).values({ name: "Test merge household" }).returning();
        const h = house.id;
        const [person] = await tx.insert(schema.users).values({ householdId: h, email: `merge-${randomUUID()}@example.test`, displayName: "Test" }).returning();
        const feed = async (provider: "simplefin" | "plaid", name: string, more: Partial<typeof accounts.$inferInsert>) => {
          const [c] = await tx.insert(connections).values({ householdId: h, userId: person.id, provider, displayName: name }).returning();
          const [a] = await tx
            .insert(accounts)
            .values({ householdId: h, connectionId: c.id, provider, externalId: randomUUID(), createdByUserId: person.id, name, accountClass: "retirement", currentBalanceCents: 30_000, ...more })
            .returning();
          await tx.insert(schema.accountMembers).values({ accountId: a.id, userId: person.id, accessLevel: "owner" });
          return a;
        };
        const other = randomUUID();
        const main = await feed("simplefin", "Test plan", {
          countInCashFlow: true,
          metadata: { card: { limitCents: 500_000, closingDay: 12 }, debt: { kind: "other", aprMilli: 6875 }, balanceDate: "main", notDuplicateOf: [other] },
        });
        const spare = await feed("plaid", "Test plan feed", { metadata: { balanceDate: "spare" }, mergedIntoId: main.id });
        const lot = { securityKey: "FUND", name: "Test fund", quantity: "3", price: "100", marketValueCents: 30_000 };
        await tx.insert(holdings).values({ ...lot, accountId: main.id, expenseRatioPpm: 450 });
        if (feedHoldings) await tx.insert(holdings).values({ ...lot, accountId: spare.id });

        // Everything that names the account by its id.
        const [goal] = await tx.insert(goals).values({ householdId: h, name: "Test goal", tracking: "accounts", targetCents: 100_000 }).returning();
        await tx.insert(goalAccounts).values({ goalId: goal.id, accountId: main.id });
        const report = (mode: "only" | "except", values: string[]) => ({
          householdId: h, ownerUserId: person.id, name: mode, definition: { ...DEFAULT_CUSTOM, scope: "all" as const, accounts: { mode, values } },
        });
        await tx.insert(savedReports).values([report("only", [other, main.id]), report("except", [main.id])]);
        await tx.insert(retirementPlans).values({
          householdId: h, ownerUserId: person.id, name: "Test plan",
          plan: { birthYear: 1980, retireAge: 65, endAge: 90, accountIds: [spare.id, main.id, other], otherCents: 0, contributionCents: 0, spendingCents: 0, ...DEFAULT_RATES, incomes: [], events: [] },
        });
        await tx.insert(plannedBonuses).values({
          householdId: h, ownerUserId: person.id, name: "Test bonus", month: "2026-06-01", amountCents: 300,
          parts: [{ kind: "goal", id: goal.id, cents: 100 }, { kind: "debt", id: main.id, cents: 200 }],
        });

        // A retirement plan's import (its days' balances and holdings, and a row) and a PDF statement.
        await tx.insert(accountBalanceSnapshots).values(days.map((d, i) => ({ accountId: main.id, snapshotDate: d, balanceCents: 10_000 * (i + 1), source: i ? "priced" : "statement" })));
        await tx.insert(holdingSnapshots).values(days.map((d, i) => ({ accountId: main.id, securityKey: "FUND", snapshotDate: d, quantity: String(i + 1), price: "100", marketValueCents: 10_000 * (i + 1) })));
        const own = { householdId: h, userId: person.id, accountId: main.id };
        const [plan] = await tx
          .insert(importBatches)
          .values({ ...own, kind: "plan", details: { plan: { from: days[0], to: days[2], statementDays: [days[0]], keys: ["FUND"], statements: 1, funds: [], exchanges: [], carried: null } } })
          .returning();
        const [pdf] = await tx
          .insert(importBatches)
          .values({ ...own, kind: "transactions", fileName: "test.pdf", details: { accountIds: [main.id], closing: "2026-03-20", statement: { accountId: main.id, dates: ["2026-03-20"] } } })
          .returning();
        const [row] = await tx
          .insert(transactions)
          .values({ householdId: h, accountId: main.id, externalId: `plan:${randomUUID()}`, date: days[0], amountCents: 10_000, rawDescription: "TEST", payee: "Test", importBatchId: plan.id })
          .returning();

        if (switchFirst) await promoteSource(tx, h, main, spare, today);
        await handOverGroupsOf(tx, h, main.connectionId, today);
        await tx.delete(connections).where(eq(connections.id, main.connectionId));

        const left = await tx.select().from(accounts).where(eq(accounts.householdId, h));
        assert.equal(left.length, 1);
        const [kept] = left;
        assert.equal(kept.id, spare.id);
        assert.equal(kept.mergedIntoId, null);
        assert.equal(kept.countInCashFlow, true);
        assert.deepEqual(kept.metadata, {
          card: { limitCents: 500_000, closingDay: 12 }, debt: { kind: "other", aprMilli: 6875 }, balanceDate: "spare", notDuplicateOf: [other],
        });
        const [held] = await tx.select().from(holdings).where(eq(holdings.accountId, spare.id));
        assert.equal(held?.expenseRatioPpm, feedHoldings ? 450 : undefined);

        assert.deepEqual((await tx.select({ id: goalAccounts.accountId }).from(goalAccounts).where(eq(goalAccounts.goalId, goal.id))).map((g) => g.id), [spare.id]);
        const reports = await tx.select().from(savedReports).where(eq(savedReports.householdId, h));
        assert.deepEqual(Object.fromEntries(reports.map((r) => [r.name, r.definition.accounts])), {
          only: { mode: "only", values: [other, spare.id] },
          except: { mode: "except", values: [spare.id] },
        });
        const [saved] = await tx.select().from(retirementPlans).where(eq(retirementPlans.householdId, h));
        assert.deepEqual(saved.plan.accountIds, [spare.id, other], "named once");
        const [bonus] = await tx.select().from(plannedBonuses).where(eq(plannedBonuses.householdId, h));
        assert.deepEqual(bonus.parts.map((p) => p.id), [goal.id, spare.id]);

        // The imports are still there, so their rows keep them and Undo works.
        const batches = new Map((await tx.select().from(importBatches).where(eq(importBatches.householdId, h))).map((b) => [b.id, b]));
        assert.equal(batches.get(pdf.id)?.accountId, spare.id);
        assert.deepEqual(batches.get(pdf.id)?.details, { accountIds: [spare.id], closing: "2026-03-20", statement: { accountId: spare.id, dates: ["2026-03-20"] } });
        const [moved] = await tx.select().from(transactions).where(eq(transactions.id, row.id));
        assert.deepEqual([moved.accountId, moved.importBatchId], [spare.id, plan.id]);
        const kept1 = batches.get(plan.id);
        assert.equal(kept1?.accountId, spare.id);
        const details = kept1!.details.plan as Parameters<typeof removePlanDays>[3];
        assert.equal(details?.from, feedHoldings ? days[0] : "", "a plan's days count as whole only with their holdings");
        const history = () => tx.select({ d: holdingSnapshots.snapshotDate }).from(holdingSnapshots).where(eq(holdingSnapshots.accountId, spare.id)).orderBy(asc(holdingSnapshots.snapshotDate));
        assert.deepEqual((await history()).map((x) => x.d), feedHoldings ? days : []);
        assert.equal(await removePlanDays(tx, spare.id, plan.id, details), 3, "Undo takes the plan's three days");
        assert.equal((await history()).length, 0);
        const rest = await tx.select().from(accountBalanceSnapshots).where(and(eq(accountBalanceSnapshots.accountId, spare.id), sql`source <> 'derived'`));
        assert.deepEqual(rest.map((r) => r.snapshotDate), [today]);
      });
    await removed(true, false);
    await removed(false, false);
    await removed(true, true);

    // Merging a second account in is not a replacement: "all but the duplicate" must not leave the kept one out.
    await inRollback(async (tx) => {
      const rows = await tx.select().from(accounts).where(and(eq(accounts.householdId, householdId), sql`merged_into_id is null and account_class = 'checking'`)).limit(1);
      const into = first(rows);
      const [from] = await tx.insert(accounts).values({ ...into, id: undefined, externalId: randomUUID(), name: "Test duplicate" }).returning();
      const [goal] = await tx.insert(goals).values({ householdId, name: "Test goal", tracking: "accounts", targetCents: 100_000 }).returning();
      await tx.insert(goalAccounts).values({ goalId: goal.id, accountId: from.id });
      const made = await tx
        .insert(savedReports)
        .values((["only", "except"] as const).map((mode) => ({ householdId, ownerUserId: ownerId, name: mode, definition: { ...DEFAULT_CUSTOM, scope: "all" as const, accounts: { mode, values: [from.id] } } })))
        .returning();
      await foldAccountInto(tx, householdId, from, into, today);
      const after = await tx.select().from(savedReports).where(eq(savedReports.householdId, householdId));
      const values = (name: string) => after.find((r) => made.some((m) => m.id === r.id && m.name === name))?.definition.accounts.values;
      assert.deepEqual(values("only"), [into.id]);
      assert.deepEqual(values("except"), [from.id]);
      assert.deepEqual((await tx.select({ id: goalAccounts.accountId }).from(goalAccounts).where(eq(goalAccounts.goalId, goal.id))).map((g) => g.id), [from.id]);
    });
  });

  test("turning an account's balances around takes its days and its imports' balances along, and nobody else's", async () => {
    const { eq, inArray, sql } = await import("drizzle-orm");
    const { accountBalanceSnapshots, accounts, importBatches, transactions } = await import("@/lib/db/schema");
    const { flipBalances } = await import("@/lib/finance/polarity");
    await inRollback(async (tx) => {
      const [like] = await tx.select().from(accounts).where(eq(accounts.id, accountIds[0]));
      const made = await tx
        .insert(accounts)
        .values(["Test one", "Test two"].map((name) => ({ ...like, id: undefined, externalId: randomUUID(), name, currentBalanceCents: 500, metadata: {} })))
        .returning();
      const [one, two] = made.map((a) => a.id);
      await tx.insert(accountBalanceSnapshots).values([one, two].flatMap((accountId) => [
        { accountId, snapshotDate: "2026-03-18", balanceCents: 400, source: "statement" },
        { accountId, snapshotDate: "2026-03-19", balanceCents: 500, source: "cron" },
      ]));
      await tx.insert(transactions).values({ householdId, accountId: one, externalId: `test:${randomUUID()}`, date: "2026-03-10", amountCents: -100, rawDescription: "TEST", payee: "Test" });
      const own = { householdId, userId: ownerId, kind: "transactions" };
      const statement = (accountId: string) => ({ accountId, dates: ["2026-03-18"], opening: null, closing: { date: "2026-03-18", cents: 400 } });
      // One import over several accounts names its statement's own; an undone one is history.
      const batches = await tx
        .insert(importBatches)
        .values([
          { ...own, accountId: null, details: { accountIds: [one, two], statement: statement(one) } },
          { ...own, accountId: two, details: { statement: statement(two) } },
          { ...own, accountId: one, undoneAt: new Date(), details: { statement: statement(one) } },
        ])
        .returning();
      await flipBalances(tx, one);
      const now = await tx.execute<{ id: string; c: number; days: number[]; rows: number }>(sql`
        select a.id::text as id, a.current_balance_cents::int as c,
          (select array_agg(balance_cents::int order by snapshot_date) from account_balance_snapshots s where s.account_id = a.id) as days,
          (select coalesce(sum(amount_cents), 0)::int from transactions t where t.account_id = a.id) as rows
        from accounts a where a.id in (${one}::uuid, ${two}::uuid) order by a.name`);
      assert.deepEqual(now.map((r) => [r.c, r.days, r.rows]), [[-500, [-400, -500], -100], [500, [400, 500], 0]]);
      const after = await tx.select().from(importBatches).where(inArray(importBatches.id, batches.map((b) => b.id)));
      const closing = batches.map((b) => (after.find((x) => x.id === b.id)!.details.statement as ReturnType<typeof statement>).closing.cents);
      assert.deepEqual(closing, [-400, 400, 400]);
    });
  });

  test("an outage never unregisters a phone; one refused for a week, or ended, is dropped and its person told", async (t) => {
    const { and, eq, sql } = await import("drizzle-orm");
    const { createECDH, randomBytes } = await import("node:crypto");
    const { EventEmitter } = await import("node:events");
    const https = (await import("node:https")).default;
    const { generateVAPIDKeys } = await import("web-push");
    const { households, notifications, pushSubscriptions, users } = await import("@/lib/db/schema");
    const { notify } = await import("@/lib/notify/engine");
    const g = globalThis as unknown as { __wyvernVapid?: unknown };
    const vapid = g.__wyvernVapid;
    g.__wyvernVapid = { ...generateVAPIDKeys(), subject: "mailto:test@example.test", source: "env" };
    // The push services, answering with a status, or not at all (null: this server's internet is down).
    let phone: number | null = 201;
    const pushed: string[] = [];
    t.mock.method(https, "request", ((opts: { hostname?: string }, done: (res: unknown) => void) => {
      const status = opts.hostname === "fcm.googleapis.com" ? phone : 201;
      const req = Object.assign(new EventEmitter(), {
        write: () => true,
        destroy: () => {},
        end: () =>
          setImmediate(() => {
            if (status === null) return void req.emit("error", Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }));
            if (status < 300) pushed.push(opts.hostname!);
            const res = Object.assign(new EventEmitter(), { statusCode: status, headers: {} });
            done(res);
            res.emit("end");
          }),
      });
      return req;
    }) as unknown as typeof https.request);

    const [house] = await db.insert(households).values({ name: "Test push household" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `push-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const device = async (deviceLabel: string, host: string) => {
        const ecdh = createECDH("prime256v1");
        const [d] = await db
          .insert(pushSubscriptions)
          .values({ userId: person.id, endpoint: `https://${host}/${randomUUID()}`, p256dh: ecdh.generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url"), deviceLabel })
          .returning();
        return d.id;
      };
      const send = async (times: number) => {
        for (let i = 0; i < times; i++) await notify({ householdId: house.id, userIds: [person.id], type: "system", title: "Test", bypassQuietHours: true });
      };
      const state = async (id: string) => {
        const [d] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, id));
        return d ? [d.failureCount, d.lastError] : "gone";
      };
      const told = async () =>
        (await db.select().from(notifications).where(and(eq(notifications.userId, person.id), sql`dedupe_key like 'push-removed:%'`)).orderBy(notifications.createdAt)).map((n) => [n.title, n.pushedAt !== null]);

      const id = await device("Test phone", "fcm.googleapis.com");
      phone = null;
      await send(12);
      assert.deepEqual(await state(id), [0, "Couldn't reach the push service."]);
      phone = 503;
      await send(12);
      assert.deepEqual(await state(id), [0, "HTTP 503: The push service is unavailable right now."]);
      phone = 201;
      await send(1);
      assert.deepEqual(await state(id), [0, null], "back by itself once the internet is");
      phone = 403;
      await send(12);
      assert.equal((await state(id))[0], 12, "a busy day of refusals alone isn't enough");
      assert.deepEqual(await told(), []);

      const laptop = await device("Test laptop", "updates.push.services.mozilla.com");
      await db.update(pushSubscriptions).set({ lastSuccessAt: sql`now() - interval '8 days'`, updatedAt: sql`now() - interval '8 days'` }).where(eq(pushSubscriptions.id, id));
      pushed.length = 0;
      await send(1);
      assert.equal(await state(id), "gone");
      assert.deepEqual(await told(), [["Test phone no longer gets alerts", true]]);
      assert.deepEqual(pushed, ["updates.push.services.mozilla.com", "updates.push.services.mozilla.com"], "the alert, then the notice, on the laptop");

      // Ended by the browser: dropped at once, said once.
      const second = await device("New phone", "fcm.googleapis.com");
      phone = 410;
      await send(2);
      assert.equal(await state(second), "gone");
      assert.deepEqual((await told()).map(([title]) => title), ["Test phone no longer gets alerts", "New phone no longer gets alerts"]);
      assert.notEqual(await state(laptop), "gone");
    } finally {
      g.__wyvernVapid = vapid;
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("a connection asked to sign in again is tried on schedule: it comes back by itself, or stays asked without nagging", async (t) => {
    process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
    const { eq, sql } = await import("drizzle-orm");
    const { encryptJson } = await import("@/lib/crypto");
    const { accounts, connections, households, notifications, users } = await import("@/lib/db/schema");
    const { connectionCredentialsAad } = await import("@/lib/providers/config");
    const { runConnectionSync, runScheduledSyncs } = await import("@/lib/providers/sync-engine");
    // SimpleFIN, answering with a status, or not at all (null).
    let answer: number | null = 403;
    let asked = 0;
    t.mock.method(globalThis, "fetch", async () => {
      asked++;
      if (answer === null) throw new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }) });
      const body = { errors: [], accounts: [{ id: "a", name: "Test checking", currency: "USD", balance: "100.00", "balance-date": Math.floor(Date.now() / 1000), org: { name: "Test bank" }, transactions: [] }] };
      return Response.json(answer === 200 ? body : {}, { status: answer });
    });
    const [house] = await db.insert(households).values({ name: "Test sign-in household" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `sync-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "simplefin", displayName: "Test bank", lastSuccessAt: new Date() }).returning();
      await db
        .update(connections)
        .set({ encryptedCredentials: encryptJson({ accessUrl: "https://user:pass@beta-bridge.simplefin.org/simplefin" }, connectionCredentialsAad(conn.id)) })
        .where(eq(connections.id, conn.id));
      const scheduled = async () => {
        const before = asked;
        await runScheduledSyncs([conn.id]);
        return asked > before;
      };
      const state = async () => {
        const [c] = await db.select().from(connections).where(eq(connections.id, conn.id));
        return [c.status, c.lastError?.slice(0, 28) ?? null];
      };
      const told = async () => (await db.select().from(notifications).where(eq(notifications.userId, person.id)).orderBy(notifications.createdAt)).map((n) => n.title);
      // Another day: the last try and the notices are older, so the once-a-day key alone can't be what keeps it quiet.
      const daysPass = async (success: number) => {
        await db.update(connections).set({ lastSyncedAt: sql`now() - interval '1 day'`, lastSuccessAt: sql`now() - make_interval(days => ${success})` }).where(eq(connections.id, conn.id));
        await db.update(notifications).set({ dedupeKey: sql`dedupe_key || ':' || id` }).where(eq(notifications.userId, person.id));
      };
      const ASKED = ["reauth_required", "SimpleFIN access was revoked"];

      assert.equal(await scheduled(), true);
      assert.deepEqual(await state(), ASKED);
      assert.deepEqual(await told(), ["Test bank: sync needs re-authentication"]);

      // Still refused, unreachable, or in trouble: tried every time at first, still asked for, and said once.
      await daysPass(1);
      for (const a of [403, null, 500]) {
        answer = a;
        assert.equal(await scheduled(), true, String(a));
        assert.deepEqual(await state(), ASKED, String(a));
      }
      assert.equal((await told()).length, 1);

      // Days later: once a day.
      await daysPass(10);
      answer = 403;
      assert.equal(await scheduled(), true);
      assert.equal(await scheduled(), false, "not twice the same day");
      assert.equal((await told()).length, 1);
      // Pressed by hand it answers at once, whatever the day.
      const byHand = await runConnectionSync(conn.id, { trigger: "manual" });
      assert.equal(byHand.status, "error");

      await daysPass(10);
      answer = 200;
      assert.equal(await scheduled(), true);
      assert.deepEqual(await state(), ["active", null]);
      assert.equal((await told()).at(-1), "Test bank: syncing again");
      const many = (await told()).length;
      assert.equal(await scheduled(), true);
      assert.equal((await told()).length, many, "a working sync says nothing");
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("a member's private accounts: no one else's rule runs there, and names learned there stay off shared ones", async () => {
    const { and, eq } = await import("drizzle-orm");
    const { accountMembers, accounts, categories, categoryGroups, connections, households, merchantMemory, rules, transactions, users } = await import("@/lib/db/schema");
    const { categorize, loadCategorizationContext } = await import("@/lib/finance/categorize");
    await inRollback(async (tx) => {
      const [house] = await tx.insert(households).values({ name: "Test privacy household" }).returning();
      const h = house.id;
      const person = async (name: string) => (await tx.insert(users).values({ householdId: h, email: `${name}-${randomUUID()}@example.test`, displayName: name }).returning())[0].id;
      const [ann, ben] = [await person("ann"), await person("ben")];
      const account = async (owner: string, visibility: "personal" | "shared") => {
        const [conn] = await tx.insert(connections).values({ householdId: h, userId: owner, provider: "manual", displayName: "Test" }).returning();
        const [a] = await tx.insert(accounts).values({ householdId: h, connectionId: conn.id, provider: "manual", externalId: randomUUID(), createdByUserId: owner, name: "Test", accountClass: "checking", visibility }).returning();
        await tx.insert(accountMembers).values({ accountId: a.id, userId: owner, accessLevel: "owner" });
        return a.id;
      };
      const [annPrivate, annShared, benPrivate] = [await account(ann, "personal"), await account(ann, "shared"), await account(ben, "personal")];

      // Ben's family rule: on what the family shares and on his own, never on Ann's private account.
      const [rule] = await tx
        .insert(rules)
        .values({ householdId: h, scope: "family", name: "Hide", conditions: { payee: { op: "contains", value: "casino" } }, actions: { setExcluded: true }, createdByUserId: ben })
        .returning();
      const hides = async (accountId: string) =>
        categorize(await loadCategorizationContext(tx, h, ["casino night"]), { accountId, amountCents: -4000, description: "CASINO NIGHT" });
      assert.deepEqual([(await hides(annPrivate)).isExcluded, (await hides(annShared)).isExcluded, (await hides(benPrivate)).isExcluded], [false, true, true]);
      assert.deepEqual((await hides(annPrivate)).matchedRuleIds, [], "nor does it count as having matched there");
      // Once Ann rewrote it, it is hers.
      await tx.update(rules).set({ writtenByUserId: ann }).where(eq(rules.id, rule.id));
      assert.deepEqual([(await hides(annPrivate)).isExcluded, (await hides(annShared)).isExcluded, (await hides(benPrivate)).isExcluded], [true, true, false]);

      // What Ann called a merchant on her private account.
      const [group] = await tx.insert(categoryGroups).values({ householdId: h, name: "Test", kind: "variable" }).returning();
      const [health] = await tx.insert(categories).values({ householdId: h, groupId: group.id, name: "Health" }).returning();
      const named = async (accountId: string) => {
        const out = categorize(await loadCategorizationContext(tx, h, ["example clinic"]), { accountId, amountCents: -4000, description: "EXAMPLE CLINIC" });
        return [out.payee, out.categoryId];
      };
      await tx.insert(merchantMemory).values({ householdId: h, ownerUserId: ann, merchantKey: "example clinic", cleanPayee: "Private consultation", categoryId: health.id, isConfirmed: true });
      assert.deepEqual(await named(annPrivate), ["Private consultation", health.id]);
      assert.deepEqual(await named(annShared), ["Example Clinic", null], "neither the name nor that she knows the merchant");
      assert.deepEqual(await named(benPrivate), ["Example Clinic", null]);
      // Family memory still answers there.
      await tx.insert(merchantMemory).values({ householdId: h, ownerUserId: null, merchantKey: "example clinic", cleanPayee: "The clinic", categoryId: health.id, isConfirmed: true });
      assert.deepEqual(await named(annShared), ["The clinic", health.id]);
      assert.deepEqual(await named(annPrivate), ["Private consultation", health.id]);
      await tx.delete(merchantMemory).where(and(eq(merchantMemory.householdId, h), eq(merchantMemory.cleanPayee, "The clinic")));

      // A shared row that already shows the merchant in that category: the category goes on applying, a name only once it is there too.
      const [row] = await tx
        .insert(transactions)
        .values({ householdId: h, accountId: annShared, externalId: randomUUID(), date: "2026-01-05", amountCents: -4000, rawDescription: "EXAMPLE CLINIC", payee: "Clinic visit", merchantKey: "example clinic", categoryId: health.id })
        .returning();
      assert.deepEqual(await named(annShared), ["Example Clinic", health.id]);
      await tx.update(transactions).set({ payee: "Private consultation" }).where(eq(transactions.id, row.id));
      assert.deepEqual(await named(annShared), ["Private consultation", health.id]);
    });
  });

  test("a merged feed is never open to more people than the account it is hidden behind, unmerged or not", async () => {
    const { eq } = await import("drizzle-orm");
    const { accountMembers, accounts, connections, households, transactions, users } = await import("@/lib/db/schema");
    const { foldAccountInto, unfoldAccount } = await import("@/lib/finance/merge");
    const { closeMergedFeeds } = await import("@/lib/finance/sharing");
    await inRollback(async (tx) => {
      const [house] = await tx.insert(households).values({ name: "Test merge household" }).returning();
      const h = house.id;
      const person = async (name: string) => (await tx.insert(users).values({ householdId: h, email: `${name}-${randomUUID()}@example.test`, displayName: name }).returning())[0].id;
      const [ann, ben] = [await person("ann"), await person("ben")];
      const account = async (visibility: "personal" | "shared", ben_: "editor" | "viewer" = "editor") => {
        const [conn] = await tx.insert(connections).values({ householdId: h, userId: ann, provider: "simplefin", displayName: "Test" }).returning();
        const [a] = await tx.insert(accounts).values({ householdId: h, connectionId: conn.id, provider: "simplefin", externalId: randomUUID(), createdByUserId: ann, name: "Test", accountClass: "checking", visibility }).returning();
        await tx.insert(accountMembers).values([{ accountId: a.id, userId: ann, accessLevel: "owner" }, { accountId: a.id, userId: ben, accessLevel: ben_ }]);
        await tx.insert(transactions).values({ householdId: h, accountId: a.id, externalId: "t1", date: "2026-01-05", amountCents: -4000, rawDescription: "CLINIC", payee: "Clinic", merchantKey: "clinic" });
        return a.id;
      };
      const get = async (id: string) => (await tx.select().from(accounts).where(eq(accounts.id, id)))[0];
      const benAt = async (id: string) => (await tx.select().from(accountMembers).where(eq(accountMembers.accountId, id))).find((m) => m.userId === ben)?.accessLevel;
      const merge = async (from: string, into: string) => foldAccountInto(tx, h, await get(from), await get(into), "2026-02-01");
      const unmerge = async (id: string) => unfoldAccount(tx, h, await get(id));

      // Both shared, then the account made personal and a note written: the feed goes personal with it, at once and when it is taken out.
      const [kept, feed] = [await account("shared"), await account("shared")];
      await merge(feed, kept);
      assert.equal((await get(feed)).visibility, "shared");
      await tx.update(accounts).set({ visibility: "personal" }).where(eq(accounts.id, kept));
      await tx.update(transactions).set({ notes: "private" }).where(eq(transactions.accountId, kept));
      // As left by a version that didn't close them: unmerging still does.
      assert.deepEqual(await unmerge(feed), { restored: 1, personal: true });
      assert.deepEqual([(await get(feed)).visibility, (await get(feed)).mergedIntoId], ["personal", null]);
      assert.equal((await tx.select().from(transactions).where(eq(transactions.accountId, feed)))[0].notes, "private");

      // Merged into a personal account: closed from then on. Shared again, the feed stays closed.
      const [mine, other] = [await account("personal"), await account("shared")];
      await merge(other, mine);
      assert.equal((await get(other)).visibility, "personal");
      await tx.update(accounts).set({ visibility: "shared" }).where(eq(accounts.id, mine));
      await closeMergedFeeds(tx, mine);
      assert.deepEqual([(await unmerge(other)).personal, (await get(other)).visibility], [true, "personal"]);

      // Both shared, a viewer of the kept one: no more than a viewer of what comes out of it.
      const [watched, edited] = [await account("shared", "viewer"), await account("shared", "editor")];
      await merge(edited, watched);
      assert.deepEqual([(await unmerge(edited)).personal, (await get(edited)).visibility, await benAt(edited)], [false, "shared", "viewer"]);
    });
  });

  test("names an older version stored without their accented letters are read again, with what was learned under them", async () => {
    const { and, eq } = await import("drizzle-orm");
    const { accounts, merchantMemory, recurringSeries, savedReports, transactionAliases, transactionChanges, transactions } = await import("@/lib/db/schema");
    const { renameAccentedMerchants } = await import("@/lib/finance/merchant-backfill");
    await inRollback(async (tx) => {
      const account = first(await tx.select().from(accounts).limit(1));
      const householdId = account.householdId;
      const put = async (rawDescription: string, payee: string, merchantKey: string, rawPayload: Record<string, unknown> | null = null) =>
        (
          await tx
            .insert(transactions)
            .values({ householdId, accountId: account.id, externalId: `test-${randomUUID()}`, date: "2026-03-02", amountCents: -500, rawDescription, payee, merchantKey, rawPayload })
            .returning()
        )[0].id;
      const plain = await put("BÄCKEREI MÜLLER", "Bckerei Mller", "bckerei mller");
      const renamed = await put("BÄCKEREI MÜLLER", "The bakery", "bckerei mller");
      const named = await put("CARD 0042 XX", "Café Zoë", "caf zo", { merchant_name: "Café Zoë" });
      const other = await put("SAFEWAY – 12", "Safeway 12", "safeway 12");
      await tx.insert(transactionAliases).values({
        accountId: account.id, externalId: "test-shared", transactionId: other, householdId,
        reported: { date: "2026-03-02", authorizedDate: null, amountCents: -500, currency: "USD", description: "BÄCKEREI MÜLLER", payee: "Bckerei Mller", merchantKey: "bckerei mller", pending: false },
      });
      const [learned] = await tx.insert(merchantMemory).values({ householdId, merchantKey: "bckerei mller", cleanPayee: "Bckerei Mller" }).returning();
      const [bill] = await tx
        .insert(recurringSeries)
        .values({ householdId, name: "Bread", payee: "Bckerei Mller", merchantKey: "bckerei mller", amountCents: -500, anchorDate: "2026-03-02" })
        .returning();
      const definition = { merchants: { mode: "only", values: ["safeway", "bckerei mller"] } };
      const [report] = await tx.insert(savedReports).values({ householdId, name: "Test bread", definition: definition as never }).returning();
      const versions = await tx.select({ id: transactions.id, version: transactions.version }).from(transactions).where(eq(transactions.householdId, householdId));

      assert.equal(await renameAccentedMerchants(tx, householdId), 3);
      const read = async (id: string) => (await tx.select().from(transactions).where(eq(transactions.id, id)))[0];
      assert.deepEqual([(await read(plain)).payee, (await read(plain)).merchantKey], ["Bäckerei Müller", "backerei muller"]);
      assert.deepEqual([(await read(renamed)).payee, (await read(renamed)).merchantKey], ["The bakery", "backerei muller"]);
      assert.deepEqual([(await read(named)).payee, (await read(named)).merchantKey], ["Café Zoë", "cafe zoe"]);
      const [memory] = await tx.select().from(merchantMemory).where(and(eq(merchantMemory.householdId, householdId), eq(merchantMemory.merchantKey, "backerei muller")));
      assert.equal(memory?.cleanPayee, "Bäckerei Müller");
      assert.equal((await tx.select().from(merchantMemory).where(eq(merchantMemory.id, learned.id))).length, 0, "the old key is gone");
      const [nowBill] = await tx.select().from(recurringSeries).where(eq(recurringSeries.id, bill.id));
      assert.deepEqual([nowBill.name, nowBill.payee, nowBill.merchantKey], ["Bread", "Bäckerei Müller", "backerei muller"]);
      const [nowReport] = await tx.select().from(savedReports).where(eq(savedReports.id, report.id));
      assert.deepEqual((nowReport.definition as unknown as typeof definition).merchants.values, ["safeway", "backerei muller"]);
      const [shared] = await tx.select().from(transactionAliases).where(eq(transactionAliases.externalId, "test-shared"));
      assert.deepEqual([shared.reported?.payee, shared.reported?.merchantKey, shared.reported?.amountCents], ["Bäckerei Müller", "backerei muller", -500]);

      // Everything else is as it was, nothing is in anyone's history, and a second run finds nothing.
      const changed = new Set([plain, renamed, named]);
      for (const v of versions) if (!changed.has(v.id)) assert.equal((await read(v.id)).version, v.version);
      assert.equal((await tx.select().from(transactionChanges).where(eq(transactionChanges.transactionId, plain))).length, 0);
      assert.equal(await renameAccentedMerchants(tx, householdId), 0);
    });
  });

  test("someone's own SnapTrade key never fills another member's accounts, and stays theirs when the form is saved again", async (t) => {
    process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
    for (const k of ["SNAPTRADE_CLIENT_ID", "SNAPTRADE_CONSUMER_KEY"]) delete process.env[k];
    const { eq } = await import("drizzle-orm");
    const { encryptJson } = await import("@/lib/crypto");
    const { connections, households, syncLogs, users } = await import("@/lib/db/schema");
    const { connectionCredentialsAad, saveProviderConfig } = await import("@/lib/providers/config");
    const { keyHolderOf } = await import("@/lib/providers/key-holder");
    const { runConnectionSync } = await import("@/lib/providers/sync-engine");
    let asked = 0;
    t.mock.method(globalThis, "fetch", async () => {
      asked++;
      throw new TypeError("no network in this test");
    });
    const [house] = await db.insert(households).values({ name: "Test key household" }).returning();
    try {
      const person = async (name: string) => (await db.insert(users).values({ householdId: house.id, email: `${name}-${randomUUID()}@example.test`, displayName: name }).returning())[0].id;
      const [ann, ben] = [await person("ann"), await person("ben")];
      const connect = async (userId: string, credentials: object) => {
        const id = randomUUID();
        await db.insert(connections).values({ id, householdId: house.id, userId, provider: "snaptrade", displayName: "Test", encryptedCredentials: encryptJson(credentials, connectionCredentialsAad(id)) });
        return id;
      };
      const keys = { clientId: "TEST", consumerKey: "test" };
      await saveProviderConfig(house.id, "snaptrade", keys, ann, ann);
      assert.equal(await keyHolderOf(house.id, "snaptrade"), ann);
      const bens = await connect(ben, {});
      const res = await runConnectionSync(bens, { trigger: "manual", userId: ben });
      assert.deepEqual([res.status, res.errorCode, asked], ["error", "config", 0], "refused before anything is asked of SnapTrade");
      assert.match(res.message, /another person's own/);

      // Keys saved before the holder was asked for: Ben having saved the form last doesn't make them his once Ann uses them.
      await db.delete(connections).where(eq(connections.id, bens));
      await connect(ben, { userId: "registered", userSecret: "secret" });
      await connect(ann, {});
      await saveProviderConfig(house.id, "snaptrade", keys, ben, null);
      assert.equal(await keyHolderOf(house.id, "snaptrade"), ann);
      assert.ok((await db.select().from(syncLogs).where(eq(syncLogs.householdId, house.id))).length <= 1);
    } finally {
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("transfers pair only accounts one person can edit, and rejecting a pair frees both sides", async () => {
    const { eq, inArray } = await import("drizzle-orm");
    const { accountMembers, accounts, connections, households, transactionChanges, transactions, users } = await import("@/lib/db/schema");
    const { setActor } = await import("@/lib/db/actor");
    const { detectTransfers, dissolvePair } = await import("@/lib/finance/transfers");
    await inRollback(async (tx) => {
      const [house] = await tx.insert(households).values({ name: "Test transfer household" }).returning();
      const h = house.id;
      const person = async (name: string) => (await tx.insert(users).values({ householdId: h, email: `${name}-${randomUUID()}@example.test`, displayName: name }).returning())[0].id;
      const [ann, ben] = [await person("ann"), await person("ben")];
      const account = async (owner: string, visibility: "personal" | "shared", other?: "editor" | "viewer") => {
        const [conn] = await tx.insert(connections).values({ householdId: h, userId: owner, provider: "manual", displayName: "Test" }).returning();
        const [a] = await tx.insert(accounts).values({ householdId: h, connectionId: conn.id, provider: "manual", externalId: randomUUID(), createdByUserId: owner, name: "Test", accountClass: "checking", visibility }).returning();
        await tx.insert(accountMembers).values({ accountId: a.id, userId: owner, accessLevel: "owner" });
        if (other) await tx.insert(accountMembers).values({ accountId: a.id, userId: owner === ann ? ben : ann, accessLevel: other });
        return a.id;
      };
      let cents = 10_000;
      /** Money out of one account and into another, on one day: are the two paired? */
      const paired = async (from: string, to: string) => {
        cents += 100;
        const rows = await tx
          .insert(transactions)
          .values([-cents, cents].map((amountCents, i) => ({ householdId: h, accountId: i ? to : from, externalId: randomUUID(), date: "2026-01-05", amountCents, rawDescription: "TEST", payee: "Test" })))
          .returning();
        await detectTransfers(tx, h, { since: "2026-01-01" });
        const after = await tx.select().from(transactions).where(inArray(transactions.id, rows.map((r) => r.id)));
        const [out, into] = rows.map((r) => after.find((x) => x.id === r.id)!);
        assert.equal(out.isTransfer, into.isTransfer);
        return out.transferPairId === into.id && into.transferPairId === out.id && out.isTransfer ? [out.id, into.id] : null;
      };
      const annChecking = await account(ann, "personal");
      const annSavings = await account(ann, "personal");
      // Shared once: the dormant member row it kept opens nothing.
      const benChecking = await account(ben, "personal", "editor");
      const benCard = await account(ben, "shared", "editor");
      const benWatched = await account(ben, "shared", "viewer");
      assert.ok(await paired(annChecking, annSavings), "one person's own accounts");
      assert.equal(await paired(annChecking, benChecking), null, "two people's private accounts");
      assert.equal(await paired(annChecking, benWatched), null, "one that Ann may only look at");
      const both = await paired(annChecking, benCard);
      assert.ok(both, "a shared card Ann may edit");

      // Ben, who can't see Ann's checking, says his side is no transfer: hers counts again too, and waits for review.
      const [annRow, benRow] = both;
      await setActor(tx, "person", ben);
      await dissolvePair(tx, benRow);
      const [row] = await tx.select().from(transactions).where(eq(transactions.id, annRow));
      assert.deepEqual([row.transferPairId, row.isTransfer, row.needsReview], [null, false, true]);
      const changes = await tx.select().from(transactionChanges).where(eq(transactionChanges.transactionId, annRow));
      assert.ok(changes.length > 0 && changes.every((c) => c.actor === "auto" && c.userId === null), "her history doesn't name him");
      // What a person chose themselves stays.
      const [again] = await tx.insert(transactions).values({ householdId: h, accountId: benCard, externalId: randomUUID(), date: "2026-01-06", amountCents: 1, rawDescription: "TEST", payee: "Test", transferPairId: annRow }).returning();
      await tx.update(transactions).set({ transferPairId: again.id, isTransfer: true, transferUserSet: true, needsReview: false }).where(eq(transactions.id, annRow));
      await dissolvePair(tx, again.id);
      const [kept] = await tx.select().from(transactions).where(eq(transactions.id, annRow));
      assert.deepEqual([kept.transferPairId, kept.isTransfer, kept.needsReview], [null, true, false]);
    });
  });

  test("merging keeps two purchases of one amount apart, and unmerging gives each feed its own words back", async () => {
    const { and, eq } = await import("drizzle-orm");
    const { accountMembers, accounts, categories, categoryGroups, connections, households, transactionAliases, transactions, users } = await import("@/lib/db/schema");
    const { foldAccountInto, namesSeenTogether, unfoldAccount } = await import("@/lib/finance/merge");
    await inRollback(async (tx) => {
      const [house] = await tx.insert(households).values({ name: "Test feeds household" }).returning();
      const h = house.id;
      const [ann] = await tx.insert(users).values({ householdId: h, email: `ann-${randomUUID()}@example.test`, displayName: "Ann" }).returning();
      const [group] = await tx.insert(categoryGroups).values({ householdId: h, name: "Test", kind: "variable" }).returning();
      const [books] = await tx.insert(categories).values({ householdId: h, groupId: group.id, name: "Books" }).returning();
      type Row = [ext: string, date: string, cents: number, text: string, key: string, more?: Partial<typeof transactions.$inferInsert>];
      const account = async (rows: Row[]) => {
        const [conn] = await tx.insert(connections).values({ householdId: h, userId: ann.id, provider: "simplefin", displayName: "Test" }).returning();
        const [a] = await tx.insert(accounts).values({ householdId: h, connectionId: conn.id, provider: "simplefin", externalId: randomUUID(), createdByUserId: ann.id, name: "Test", accountClass: "checking" }).returning();
        await tx.insert(accountMembers).values({ accountId: a.id, userId: ann.id, accessLevel: "owner" });
        await tx.insert(transactions).values(rows.map(([externalId, date, amountCents, text, merchantKey, more]) => ({ householdId: h, accountId: a.id, externalId, date, amountCents, rawDescription: text, payee: text, merchantKey, ...more })));
        return a.id;
      };
      const get = async (id: string) => (await tx.select().from(accounts).where(eq(accounts.id, id)))[0];
      const rowsOf = async (id: string) => (await tx.select().from(transactions).where(eq(transactions.accountId, id)).orderBy(transactions.date, transactions.externalId)).map((r) => r);
      const kept = await account([
        ["k1", "2026-01-01", -3000, "EXAMPLE BOOKS", "example books"],
        ["k2", "2026-01-10", -1500, "WALMART", "walmart", { categoryId: books.id, notes: "a note", payee: "Walmart" }],
        ["k3", "2026-01-20", -700, "CORNER CAFE", "corner cafe", { categoryId: books.id, notes: "with Ben", payee: "The cafe" }],
      ]);
      const feed = await account([
        ["f1", "2026-01-02", -3000, "SHELL OIL", "shell oil"], // another purchase: each feed missed one
        ["f2", "2026-01-10", -1500, "WM SUPERCENTER", "wm supercenter"],
        ["f3", "2026-01-22", -700, "CORNER CAFE 2 TEST", "corner cafe 2 test"],
      ]);
      const r = await foldAccountInto(tx, h, await get(feed), await get(kept), "2026-02-01");
      assert.deepEqual(r, { matched: 2, moved: 1, otherName: 1, apart: 1 });
      assert.equal((await rowsOf(kept)).reduce((s, x) => s + x.amountCents, 0), -8200, "both $30 purchases count");
      const [alias] = await tx.select().from(transactionAliases).where(and(eq(transactionAliases.accountId, feed), eq(transactionAliases.externalId, "f2")));
      assert.equal(alias.reported?.description, "WM SUPERCENTER");

      // What the feed's next sync knows: the names it was matched under. Two names that stand apart here once may be two
      // purchases, each missed by one bank; at a second amount they are one shop under two names.
      const known = async () => [...(await namesSeenTogether(tx, feed, kept, ["wm supercenter", "shell oil", "target"], ["walmart", "example books"]))].sort();
      assert.deepEqual(await known(), ["wm supercenter|walmart"]);
      const second = (externalId: string, merchantKey: string) => ({ householdId: h, accountId: kept, externalId, date: "2026-01-15", amountCents: -4400, rawDescription: merchantKey, payee: merchantKey, merchantKey, currency: "USD" });
      await tx.insert(transactions).values([second("k4", "example books"), second(`merge:${feed}:f4`, "shell oil")]);
      assert.deepEqual(await known(), ["shell oil|example books", "wm supercenter|walmart"]);
      await tx.delete(transactions).where(and(eq(transactions.accountId, kept), eq(transactions.amountCents, -4400)));
      // A match from before names were kept says only that some name of the feed's fits, until it says one.
      await tx.update(transactionAliases).set({ reported: null }).where(and(eq(transactionAliases.accountId, feed), eq(transactionAliases.externalId, "f2")));
      assert.deepEqual([...(await namesSeenTogether(tx, feed, kept, ["target"], ["walmart"]))], ["target|walmart"]);
      await tx.update(transactionAliases).set({ reported: alias.reported }).where(and(eq(transactionAliases.accountId, feed), eq(transactionAliases.externalId, "f2")));

      assert.equal((await unfoldAccount(tx, h, await get(feed))).restored, 3);
      const view = (rows: Awaited<ReturnType<typeof rowsOf>>) => rows.map((x) => [x.externalId, x.date, x.amountCents, x.rawDescription, x.payee, x.categoryId === books.id, x.notes]);
      assert.deepEqual(view(await rowsOf(feed)), [
        ["f1", "2026-01-02", -3000, "SHELL OIL", "SHELL OIL", false, null],
        ["f2", "2026-01-10", -1500, "WM SUPERCENTER", "WM SUPERCENTER", false, null], // another name: nothing of the other's
        ["f3", "2026-01-22", -700, "CORNER CAFE 2 TEST", "The cafe", true, "with Ben"], // the same purchase: what was written on it too
      ]);
      assert.equal((await rowsOf(kept)).length, 3);
    });
  });

  test("a merged feed's sync: another purchase of the same amount stays its own, one under a known other name is recognized", async (t) => {
    process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
    const { and, eq } = await import("drizzle-orm");
    const { encryptJson } = await import("@/lib/crypto");
    const { addDays, todayISO } = await import("@/lib/dates");
    const { accounts, connections, households, transactionAliases, transactions, users } = await import("@/lib/db/schema");
    const { foldAccountInto, lockAccountGroups, unfoldAccount } = await import("@/lib/finance/merge");
    const { connectionCredentialsAad } = await import("@/lib/providers/config");
    const { runConnectionSync } = await import("@/lib/providers/sync-engine");
    const today = todayISO("UTC");
    const day = (n: number) => addDays(today, -n);
    type Row = [id: string, date: string, amount: string, text: string];
    const banks: Record<string, Row[]> = {
      kept: [["k1", day(20), "-15.00", "WALMART"]],
      feed: [["f1", day(20), "-15.00", "WM SUPERCENTER"]],
    };
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
      const bank = new URL(input instanceof Request ? input.url : input).hostname.split(".")[0];
      const list = banks[bank].map(([id, date, amount, description]) => ({ id, posted: Date.parse(`${date}T12:00:00Z`) / 1000, amount, description }));
      return Response.json({ errors: [], accounts: [{ id: bank, name: `Test ${bank}`, currency: "USD", balance: "500.00", "balance-date": Math.floor(Date.now() / 1000), org: { name: "Test bank" }, transactions: list }] });
    });
    const [house] = await db.insert(households).values({ name: "Test merged sync household", timezone: "UTC" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `merged-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const connect = async (bank: string) => {
        const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "simplefin", displayName: bank }).returning();
        await db
          .update(connections)
          .set({ encryptedCredentials: encryptJson({ accessUrl: `https://user:pass@${bank}.simplefin.org/simplefin` }, connectionCredentialsAad(conn.id)) })
          .where(eq(connections.id, conn.id));
        return conn.id;
      };
      const conns = [await connect("kept"), await connect("feed")];
      const sync = async () => {
        for (const id of conns) assert.notEqual((await runConnectionSync(id, { trigger: "manual" })).status, "error");
      };
      const get = async (ext: string) => (await db.select().from(accounts).where(and(eq(accounts.householdId, house.id), eq(accounts.externalId, ext))))[0];
      await sync();
      const [kept, feed] = [await get("kept"), await get("feed")];
      const rows = async (id: string) =>
        (await db.select().from(transactions).where(eq(transactions.accountId, id)).orderBy(transactions.date, transactions.rawDescription)).map((r) => [r.date, r.amountCents, r.rawDescription]);
      const merged = await db.transaction(async (tx) => {
        await lockAccountGroups(tx, house.id);
        return foldAccountInto(tx, house.id, feed, kept, today);
      });
      assert.deepEqual([merged.matched, merged.otherName], [1, 1]);

      // Next: the same store two days apart (its two names are known by now), and two purchases of $30 of which each bank missed one.
      banks.kept.push(["k2", day(10), "-22.00", "WALMART"], ["k3", day(6), "-30.00", "EXAMPLE BOOKS"]);
      banks.feed.push(["f2", day(8), "-22.00", "WM SUPERCENTER"], ["f3", day(5), "-30.00", "SHELL OIL"]);
      const expected = [
        [day(20), -1500, "WALMART"],
        [day(10), -2200, "WALMART"],
        [day(6), -3000, "EXAMPLE BOOKS"],
        [day(5), -3000, "SHELL OIL"],
      ];
      await sync();
      assert.deepEqual(await rows(kept.id), expected);
      await sync();
      assert.deepEqual(await rows(kept.id), expected, "again: nothing new");
      assert.deepEqual(await rows(feed.id), []);

      // The feed words one differently later: the shared row keeps the kept bank's, and the feed's is remembered for unmerging.
      banks.feed[1][3] = "WM SUPERCENTER 12";
      await sync();
      assert.deepEqual(await rows(kept.id), expected);
      const [alias] = await db.select().from(transactionAliases).where(and(eq(transactionAliases.accountId, feed.id), eq(transactionAliases.externalId, "f2")));
      assert.deepEqual([alias.reported?.description, alias.reported?.date], ["WM SUPERCENTER 12", day(8)]);
      const hidden = await get("feed");
      await db.transaction(async (tx) => {
        await lockAccountGroups(tx, house.id);
        await unfoldAccount(tx, house.id, hidden);
      });
      assert.deepEqual(await rows(feed.id), [
        [day(20), -1500, "WM SUPERCENTER"],
        [day(8), -2200, "WM SUPERCENTER 12"],
        [day(5), -3000, "SHELL OIL"],
      ]);
      await sync();
      assert.equal((await rows(feed.id)).length, 3, "synced again on its own: nothing twice");
      assert.equal((await rows(kept.id)).length, 3);
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("an account in another currency is in no total; accounts kept by hand follow the household's currency", async () => {
    const { readFile } = await import("node:fs/promises");
    const { eq, sql } = await import("drizzle-orm");
    const { addDays, todayISO } = await import("@/lib/dates");
    const { accountBalanceSnapshots, accountMembers, accounts, connections, holdings, households, recurringSeries, transactions, users } = await import("@/lib/db/schema");
    const { systemAuthFor } = await import("@/lib/auth/access");
    const { runBooksCheck } = await import("@/lib/books/check");
    const { getInvestmentsPageData } = await import("@/lib/data/investments");
    const { getOverviewData } = await import("@/lib/data/overview");
    const { getRecurringPageData } = await import("@/lib/data/recurring");
    const { flowsByCategory } = await import("@/lib/data/reports");
    const { changeHouseholdCurrency } = await import("@/lib/finance/household-currency");
    const today = todayISO("UTC");
    const [house] = await db.insert(households).values({ name: "Test two currencies household", timezone: "UTC" }).returning();
    const h = house.id;
    try {
      const [ann] = await db.insert(users).values({ householdId: h, email: `ann-${randomUUID()}@example.test`, displayName: "Ann", role: "owner" }).returning();
      const auth = systemAuthFor({ id: ann.id, householdId: h, email: ann.email, displayName: "Ann", role: "owner", avatarColor: ann.avatarColor, totpEnabled: false });
      const account = async (provider: "manual" | "simplefin", currency: string, accountClass: "checking" | "investment", cents: number, spent: number) => {
        const [conn] = await db.insert(connections).values({ householdId: h, userId: ann.id, provider, displayName: "Test" }).returning();
        const [a] = await db
          .insert(accounts)
          .values({ householdId: h, connectionId: conn.id, provider, externalId: randomUUID(), createdByUserId: ann.id, name: `${provider} ${currency}`, accountClass, currency, currentBalanceCents: cents, countInCashFlow: true })
          .returning();
        await db.insert(accountMembers).values({ accountId: a.id, userId: ann.id, accessLevel: "owner" });
        await db.insert(accountBalanceSnapshots).values({ accountId: a.id, snapshotDate: today, balanceCents: cents, source: "manual" });
        await db.insert(transactions).values({ householdId: h, accountId: a.id, externalId: randomUUID(), date: today, amountCents: -spent, currency, rawDescription: "TEST", payee: "Test", merchantKey: "test" });
        await db.insert(recurringSeries).values({ householdId: h, accountId: a.id, scope: "personal", ownerUserId: ann.id, name: "Rent", amountCents: -spent, frequency: "monthly", anchorDate: addDays(today, 5), isSubscription: true });
        return a.id;
      };
      const byHand = await account("manual", "USD", "checking", 100_00, 1_00);
      await account("simplefin", "USD", "checking", 200_00, 2_00);
      await account("simplefin", "EUR", "checking", 4_000_00, 40_00);
      const euroFunds = await account("simplefin", "EUR", "investment", 80_000_00, 800_00);
      await db.insert(holdings).values([
        { accountId: euroFunds, securityKey: "T", name: "Test", quantity: "1", price: "80000", marketValueCents: 80_000_00, currency: "EUR", securityType: "other" },
        { accountId: byHand, securityKey: "U", name: "Test", quantity: "1", price: "100", marketValueCents: 100_00, currency: "USD", securityType: "other", isManual: true },
      ]);
      const all = async () => (await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.householdId, h))).map((a) => a.id);
      const totals = async () => {
        const o = await getOverviewData(auth, "all", today.slice(0, 7), today);
        const r = await getRecurringPageData(auth, "all", today.slice(0, 7), today, { suggestions: false });
        const inv = await getInvestmentsPageData(auth, "all", today);
        return {
          netWorth: o.netWorth.current,
          spent: Math.abs((await flowsByCategory(await all(), today, today)).reduce((s, f) => s + f.net, 0)),
          bills: -r.summary.monthlyBills,
          due: -r.forecast.totalOutflow,
          listed: r.series.map((s) => s.otherCurrency).sort(),
          invested: inv.totals.valueCents,
        };
      };
      assert.deepEqual(await totals(), { netWorth: 300_00, spent: 3_00, bills: 3_00, due: 3_00, listed: ["EUR", "EUR", null, null], invested: 100_00 });
      const failed = async () => (await runBooksCheck(h)).flatMap((r) => [...r.checks, ...r.people.flatMap((p) => p.checks)]).filter((c) => c.failed).map((c) => c.name);
      assert.deepEqual(await failed(), []);

      // Counting in euros instead: what is kept by hand follows, the dollar bank is what's left out now.
      await db.transaction((tx) => changeHouseholdCurrency(tx, h, "EUR"));
      const later = await totals();
      assert.equal(later.netWorth, 84_100_00);
      assert.deepEqual([later.spent, later.bills, later.listed.filter(Boolean)], [841_00, 841_00, ["USD"]]);
      const kinds = async () => [
        (await db.select({ c: accounts.currency }).from(accounts).where(eq(accounts.id, byHand)))[0].c,
        (await db.select({ c: transactions.currency }).from(transactions).where(eq(transactions.accountId, byHand)))[0].c,
        (await db.select({ c: holdings.currency }).from(holdings).where(eq(holdings.accountId, byHand)))[0].c,
      ];
      assert.deepEqual(await kinds(), ["EUR", "EUR", "EUR"]);
      assert.deepEqual(await failed(), []);

      // As an earlier version left it (0037): kept by hand, in a household that counts in euros, saved as dollars.
      await inRollback(async (tx) => {
        await tx.update(accounts).set({ currency: "USD" }).where(eq(accounts.id, byHand));
        await tx.update(transactions).set({ currency: "USD" }).where(eq(transactions.accountId, byHand));
        await tx.update(holdings).set({ currency: "USD" }).where(eq(holdings.accountId, byHand));
        for (const s of (await readFile("drizzle/0037_household_currency.sql", "utf8")).split("--> statement-breakpoint")) await tx.execute(sql.raw(s));
        const [a] = await tx.select({ c: accounts.currency }).from(accounts).where(eq(accounts.id, byHand));
        const [x] = await tx.select({ c: transactions.currency }).from(transactions).where(eq(transactions.accountId, byHand));
        const [p] = await tx.select({ c: holdings.currency }).from(holdings).where(eq(holdings.accountId, byHand));
        const banks = await tx.select({ c: accounts.currency }).from(accounts).where(eq(accounts.householdId, h));
        assert.deepEqual([a.c, x.c, p.c, banks.map((b) => b.c).sort()], ["EUR", "EUR", "EUR", ["EUR", "EUR", "EUR", "USD"]]);
      });
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, h));
      await db.delete(households).where(eq(households.id, h));
    }
  });

  test("a daily alert that fails doesn't stop the others, and only it is tried again", async (t) => {
    const { and, eq, sql } = await import("drizzle-orm");
    const { addDays, todayISO } = await import("@/lib/dates");
    const { accountMembers, accounts, connections, households, notificationPreferences, notifications, recurringSeries, systemSettings, users } = await import("@/lib/db/schema");
    const { runDailyRoutines } = await import("@/lib/notify/jobs");
    const logged = t.mock.method(console, "error", () => undefined);
    // A household currency that can't be written: the reminder of a bill on no account (in the household's currency) fails, the
    // forecast of an account in dollars doesn't. The bill on that account comes later than reminders look, and overdraws it.
    const [house] = await db.insert(households).values({ name: "Test alerts household", baseCurrency: "???", timezone: "UTC" }).returning();
    const [person] = await db.insert(users).values({ householdId: house.id, email: `alerts-${randomUUID()}@example.test`, displayName: "Test" }).returning();
    try {
      await db.insert(notificationPreferences).values({ userId: person.id, digestHour: 0, digestFrequency: "off", timezone: "UTC", pushEnabled: false });
      const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "manual", displayName: "Test" }).returning();
      const [checking] = await db
        .insert(accounts)
        .values({ householdId: house.id, connectionId: conn.id, provider: "manual", externalId: randomUUID(), createdByUserId: person.id, name: "Test checking", accountClass: "checking", currency: "USD", currentBalanceCents: 20_000 })
        .returning();
      await db.insert(accountMembers).values({ accountId: checking.id, userId: person.id, accessLevel: "owner" });
      const due = addDays(todayISO("UTC"), 2);
      await db.insert(recurringSeries).values({ householdId: house.id, accountId: null, scope: "personal", ownerUserId: person.id, name: "Test rent", amountCents: -15_000, frequency: "monthly", anchorDate: due, nextDueDate: due });
      const later = addDays(todayISO("UTC"), 10);
      await db.insert(recurringSeries).values({ householdId: house.id, accountId: checking.id, scope: "personal", ownerUserId: person.id, name: "Test insurance", amountCents: -25_000, frequency: "monthly", anchorDate: later, nextDueDate: later });
      const told = async () => (await db.select({ type: notifications.type }).from(notifications).where(eq(notifications.userId, person.id))).map((n) => n.type).sort();
      const run = () => runDailyRoutines({ only: [person.id] });

      const first = await run();
      assert.deepEqual(first.failed, ["bill reminders"]);
      assert.deepEqual(await told(), ["low_balance"]);
      assert.equal(logged.mock.callCount(), 1);

      // An hour later, still failing: only the bill reminders are tried, so a cleared warning isn't sent a second time.
      await db.delete(notifications).where(and(eq(notifications.userId, person.id), eq(notifications.type, "low_balance")));
      assert.deepEqual((await run()).failed, ["bill reminders"]);
      assert.deepEqual(await told(), []);

      await db.update(households).set({ baseCurrency: "USD" }).where(eq(households.id, house.id));
      assert.deepEqual((await run()).failed, []);
      assert.deepEqual(await told(), ["bill_upcoming"]);
      assert.equal((await run()).users, 0, "done for the day");
    } finally {
      await db.update(systemSettings).set({ value: sql`${systemSettings.value} - ${person.id}::text` }).where(eq(systemSettings.key, "notify_daily_runs"));
      await db.delete(recurringSeries).where(eq(recurringSeries.householdId, house.id));
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("a second charge of the same amount is announced, a pending one that posts under a new id isn't", async () => {
    const { and, eq } = await import("drizzle-orm");
    const { addDays, dayLabel, todayISO } = await import("@/lib/dates");
    const { accountMembers, accounts, connections, households, notificationPreferences, notifications, transactions, users } = await import("@/lib/db/schema");
    const { scanNewTransactions } = await import("@/lib/notify/jobs");
    const [house] = await db.insert(households).values({ name: "Test repeats household", timezone: "UTC" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `repeats-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      await db.insert(notificationPreferences).values({ userId: person.id, largeTransactionThresholdCents: 10_000, pushEnabled: false });
      const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "demo", displayName: "Test" }).returning();
      const [card] = await db
        .insert(accounts)
        .values({ householdId: house.id, connectionId: conn.id, provider: "demo", externalId: randomUUID(), createdByUserId: person.id, name: "Test checking", accountClass: "checking" })
        .returning();
      await db.insert(accountMembers).values({ accountId: card.id, userId: person.id, accessLevel: "owner" });
      const today = todayISO("UTC");
      const charge = async (amountCents: number, payee: string, date: string, status: "pending" | "posted" = "posted") =>
        (
          await db
            .insert(transactions)
            .values({ householdId: house.id, accountId: card.id, externalId: randomUUID(), date, amountCents, currency: "USD", rawDescription: payee, payee, status })
            .returning({ id: transactions.id })
        )[0].id;
      const told = async (type: "large_transaction" | "fee") => {
        // Node's clock can be a few milliseconds behind the database's, and a scan leaves out rows from after it began.
        await new Promise((r) => setTimeout(r, 50));
        await scanNewTransactions();
        const rows = await db
          .select({ body: notifications.body, data: notifications.data })
          .from(notifications)
          .where(and(eq(notifications.userId, person.id), eq(notifications.type, type)))
          .orderBy(notifications.createdAt, notifications.id);
        return rows;
      };

      // Twice in one sync, then once more days later.
      const first = await charge(-25_000, "Test gym", addDays(today, -4));
      const second = await charge(-25_000, "Test gym", addDays(today, -4));
      assert.deepEqual(new Set((await told("large_transaction")).map((n) => n.data?.transactionId)), new Set([first, second]));
      await charge(-25_000, "Test gym", today);
      const gym = await told("large_transaction");
      assert.equal(gym.length, 3);
      assert.match(gym[1].body!, /the same amount as another that day$/);
      assert.ok(gym[2].body!.endsWith(`the same amount as on ${dayLabel(addDays(today, -4))}`), gym[2].body!);
      assert.equal((await told("large_transaction")).length, 3, "the next scan covers them again and says nothing");

      // A pending charge posts under a new id (its row replaced): the notice follows it. The same amount again is news.
      const pending = await charge(-30_000, "Test hotel", addDays(today, -1), "pending");
      assert.equal((await told("large_transaction")).length, 4);
      await db.delete(transactions).where(eq(transactions.id, pending));
      const postedAs = await charge(-30_000, "Test hotel", addDays(today, -1));
      const hotel = await told("large_transaction");
      assert.equal(hotel.length, 4);
      assert.equal(hotel[3].data?.transactionId, postedAs);
      await charge(-30_000, "Test hotel", today);
      assert.equal((await told("large_transaction")).length, 5);
      // The sync engine keeps the pending row: it counts as new when it posts. The same amount says nothing, more is news.
      const kept = await charge(-40_000, "Test rental", addDays(today, -1), "pending");
      assert.equal((await told("large_transaction")).length, 6);
      const posts = (amountCents: number) => db.update(transactions).set({ status: "posted", amountCents, createdAt: new Date() }).where(eq(transactions.id, kept));
      await posts(-40_000);
      assert.equal((await told("large_transaction")).length, 6);
      await posts(-90_000);
      assert.equal((await told("large_transaction")).length, 7);

      // Fees go the same way.
      await charge(-3_500, "Overdraft fee", addDays(today, -2));
      assert.equal((await told("fee")).length, 1);
      await charge(-3_500, "Overdraft fee", today);
      const fees = await told("fee");
      assert.equal(fees.length, 2);
      assert.ok(fees[1].body!.endsWith(`the same amount as on ${dayLabel(addDays(today, -2))}`), fees[1].body!);
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("a sync keeps the balance a statement or file gave today, and settings saved while it runs", async (t) => {
    process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
    const { and, eq, sql } = await import("drizzle-orm");
    const { encryptJson } = await import("@/lib/crypto");
    const { todayISO } = await import("@/lib/dates");
    const { accountBalanceSnapshots, accounts, connections, households, users } = await import("@/lib/db/schema");
    const { runLedgerIntegrity } = await import("@/lib/books/ledger-integrity");
    const { connectionCredentialsAad } = await import("@/lib/providers/config");
    const { runConnectionSync } = await import("@/lib/providers/sync-engine");
    let balance = "500.00";
    let during: (() => Promise<unknown>) | null = null;
    t.mock.method(globalThis, "fetch", async () => {
      await during?.();
      return Response.json({ errors: [], accounts: [{ id: "a", name: "Test checking", currency: "USD", balance, "balance-date": Math.floor(Date.now() / 1000), org: { name: "Test bank" }, transactions: [] }] });
    });
    const [house] = await db.insert(households).values({ name: "Test stated balance household", timezone: "UTC" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `stated-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "simplefin", displayName: "Test bank" }).returning();
      await db
        .update(connections)
        .set({ encryptedCredentials: encryptJson({ accessUrl: "https://user:pass@beta-bridge.simplefin.org/simplefin" }, connectionCredentialsAad(conn.id)) })
        .where(eq(connections.id, conn.id));
      const today = todayISO("UTC");
      const sync = async () => assert.notEqual((await runConnectionSync(conn.id, { trigger: "manual" })).status, "error");
      const state = async () => {
        const [a] = await db.select().from(accounts).where(eq(accounts.householdId, house.id));
        const [s] = await db.select().from(accountBalanceSnapshots).where(and(eq(accountBalanceSnapshots.accountId, a.id), eq(accountBalanceSnapshots.snapshotDate, today)));
        return { id: a.id, metadata: a.metadata, current: a.currentBalanceCents, recorded: s.balanceCents, source: s.source };
      };
      await sync();
      const { id } = await state();
      balance = "510.00";
      await sync();
      assert.deepEqual([(await state()).recorded, (await state()).source], [51_000, "sync"], "its own balance follows the newest sync");

      for (const source of ["statement", "import", "email"]) {
        await db.update(accountBalanceSnapshots).set({ balanceCents: 48_000, source }).where(eq(accountBalanceSnapshots.accountId, id));
        balance = source === "statement" ? "520.00" : "530.00";
        await sync();
        const s = await state();
        assert.deepEqual([s.recorded, s.source, s.current], [48_000, source, source === "statement" ? 52_000 : 53_000]);
        const [report] = await runLedgerIntegrity(db, house.id);
        assert.equal(report?.checks.find((c) => c.id === "today-balance-differs")?.count, 0, source);
      }
      // A person's own count gives way to a newer balance from the bank.
      await db.update(accountBalanceSnapshots).set({ balanceCents: 1, source: "manual" }).where(eq(accountBalanceSnapshots.accountId, id));
      await sync();
      assert.deepEqual([(await state()).recorded, (await state()).source], [53_000, "sync"]);

      during = () => db.update(accounts).set({ metadata: sql`jsonb_set(${accounts.metadata}, '{card}', '{"closingDay": 5}'::jsonb)` }).where(eq(accounts.id, id));
      await sync();
      assert.deepEqual((await state()).metadata?.card, { closingDay: 5 });
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("what is saved on a property while its value is looked up stays", async () => {
    const { eq } = await import("drizzle-orm");
    const { accounts, connections, households, users } = await import("@/lib/db/schema");
    const { changeProperty } = await import("@/lib/property/valuation");
    await inRollback(async (tx) => {
      const [house] = await tx.insert(households).values({ name: "Test property household" }).returning();
      const [person] = await tx.insert(users).values({ householdId: house.id, email: `home-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await tx.insert(connections).values({ householdId: house.id, userId: person.id, provider: "manual", displayName: "Test" }).returning();
      const [home] = await tx
        .insert(accounts)
        .values({ householdId: house.id, connectionId: conn.id, provider: "manual", externalId: randomUUID(), createdByUserId: person.id, name: "Test home", accountClass: "real_estate", metadata: { note: "kept", property: { address: "1 Test St", autoValue: true, last: null } } })
        .returning();
      const property = async () => (await tx.select({ m: accounts.metadata }).from(accounts).where(eq(accounts.id, home.id)))[0].m as { note: string; property: Record<string, unknown> };
      assert.equal(await changeProperty(tx, home.id, "1 Test St ", { error: "no answer", errorDate: "2026-03-01" }), true);
      assert.deepEqual(await property(), { note: "kept", property: { address: "1 Test St", autoValue: true, last: null, error: "no answer", errorDate: "2026-03-01" } });
      assert.equal(await changeProperty(tx, home.id, "2 Other St", { error: "late" }), false, "the address was changed meanwhile");
      assert.equal((await property()).property.error, "no answer");
    });
  });

  test("a fund a bank lists twice in one account is kept whole", async (t) => {
    process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";
    const { eq } = await import("drizzle-orm");
    const { encryptJson } = await import("@/lib/crypto");
    const { accounts, connections, holdings, households, users } = await import("@/lib/db/schema");
    const { connectionCredentialsAad } = await import("@/lib/providers/config");
    const { runConnectionSync } = await import("@/lib/providers/sync-engine");
    const lot = (id: string, shares: string, value: string) => ({ id, symbol: "TESTX", description: "Test fund", shares, market_value: value, cost_basis: value, purchase_price: "0", currency: "USD" });
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({
        errors: [],
        accounts: [{ id: "a", name: "Test brokerage", currency: "USD", balance: "350.00", "balance-date": Math.floor(Date.now() / 1000), org: { name: "Test bank" }, transactions: [], holdings: [lot("1", "1", "100.00"), lot("2", "2.5", "250.00")] }],
      }),
    );
    const [house] = await db.insert(households).values({ name: "Test twice-listed fund household", timezone: "UTC" }).returning();
    try {
      const [person] = await db.insert(users).values({ householdId: house.id, email: `fund-${randomUUID()}@example.test`, displayName: "Test" }).returning();
      const [conn] = await db.insert(connections).values({ householdId: house.id, userId: person.id, provider: "simplefin", displayName: "Test bank" }).returning();
      await db
        .update(connections)
        .set({ encryptedCredentials: encryptJson({ accessUrl: "https://user:pass@beta-bridge.simplefin.org/simplefin" }, connectionCredentialsAad(conn.id)) })
        .where(eq(connections.id, conn.id));
      for (let i = 0; i < 2; i++) {
        assert.notEqual((await runConnectionSync(conn.id, { trigger: "manual" })).status, "error");
        const rows = await db.select({ q: holdings.quantity, v: holdings.marketValueCents }).from(holdings).innerJoin(accounts, eq(accounts.id, holdings.accountId)).where(eq(accounts.householdId, house.id));
        assert.deepEqual(rows, [{ q: "3.500000", v: 35_000 }], `sync ${i + 1}`);
      }
    } finally {
      await db.delete(accounts).where(eq(accounts.householdId, house.id));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("made-up addresses don't get past the sign-in limit, and one person's wrong tries don't lock the others out", async () => {
    const { eq, inArray, sql } = await import("drizzle-orm");
    const { loginAttempts } = await import("@/lib/db/schema");
    const { MAX_FAILURES_PER_PEER, reserveLoginAttempt, settleLoginAttempt } = await import("@/lib/auth/rate-limit");
    const run = randomUUID().slice(0, 8);
    const [lan, proxy] = [`lan-${run}`, `proxy-${run}`];
    let n = 0;
    const fresh = (peer: string) => reserveLoginAttempt(`${run}-${++n}@example.test`, { ip: `claimed-${run}-${n}`, peer });
    try {
      // Another account and another made-up address with every try, all sent at once: the connection's own address counts them.
      const tries = await Promise.all(Array.from({ length: MAX_FAILURES_PER_PEER + 10 }, () => fresh(lan)));
      assert.equal(tries.filter((r) => r.allowed).length, MAX_FAILURES_PER_PEER);
      const late = await fresh(lan);
      assert.ok(!late.allowed && late.retryAfterSeconds > 14 * 60 && late.retryAfterSeconds <= 15 * 60);
      assert.equal((await fresh(proxy)).allowed, true, "another connection isn't affected");
      await db.update(loginAttempts).set({ attemptedAt: sql`now() - interval '16 minutes'` }).where(eq(loginAttempts.peerAddress, lan));
      assert.equal((await fresh(lan)).allowed, true, "over after 15 minutes");

      // Behind one proxy: five wrong tries lock their own address, not the household's.
      const guesser = { ip: `guesser-${run}`, peer: proxy };
      for (let i = 0; i < 5; i++) assert.equal((await reserveLoginAttempt(`${run}-g${i}@example.test`, guesser)).allowed, true);
      assert.equal((await reserveLoginAttempt(`${run}-g5@example.test`, guesser)).allowed, false);
      const right = await fresh(proxy);
      assert.ok(right.allowed && right.failures === 0);
      await settleLoginAttempt(right.attemptId, true, "ok");
      // Right sign-ins never count toward the connection's limit.
      for (let i = 0; i < MAX_FAILURES_PER_PEER; i++) {
        const r = await fresh(proxy);
        assert.ok(r.allowed, `sign-in ${i}`);
        await settleLoginAttempt(r.attemptId, true, "ok");
      }

      // A stranger from outside uses up the connection's limit: whoever signed in from their address before still gets in.
      const [email, home] = [`${run}-ann@example.test`, `home-${run}`];
      const ann = async (key: string, ip: string, reason: string | null) => {
        const r = await reserveLoginAttempt(key, { ip, peer: proxy });
        if (r.allowed && reason) await settleLoginAttempt(r.attemptId, reason !== "bad_credentials", reason);
        return r.allowed;
      };
      assert.equal(await ann(email, home, "ok"), true);
      assert.equal(await ann(email, `half-${run}`, "password_ok_mfa_pending"), true);
      while ((await fresh(proxy)).allowed);
      assert.equal(await ann(email, `new-${run}`, null), false, "a new address waits");
      assert.equal(await ann(`2fa:${email}`, `half-${run}`, null), false, "so does one where only the password was right");
      assert.equal(await ann(`${run}-ben@example.test`, home, null), false, "and somebody else from hers");
      for (const key of [email, `2fa:${email}`, `passkey:${email}`, `reauth:${email}`]) assert.equal(await ann(key, home, "ok"), true, key);
      // Claiming her address gives nobody more than five tries.
      for (let i = 0; i < 5; i++) assert.equal(await ann(email, home, "bad_credentials"), true);
      assert.equal(await ann(email, home, null), false);
    } finally {
      await db.delete(loginAttempts).where(inArray(loginAttempts.peerAddress, [lan, proxy]));
    }
  });

  test("a password set on the server: signs in at once, ends what the old one opened, and touches nobody else", async () => {
    const { eq, inArray } = await import("drizzle-orm");
    const { aiAccessTokens, households, loginAttempts, passkeys, sessions, users } = await import("@/lib/db/schema");
    const { peopleToReset, setForgottenPassword } = await import("@/lib/auth/password-reset");
    const { hashPassword, verifyPassword } = await import("@/lib/auth/password");
    const { reserveLoginAttempt } = await import("@/lib/auth/rate-limit");
    const run = randomUUID().slice(0, 8);
    const [house] = await db.insert(households).values({ name: "Test forgotten password household" }).returning();
    const peer = `peer-${run}`;
    try {
      const old = await hashPassword("Old-Harbor-17-lights");
      const person = async (name: string, role: "owner" | "member") => {
        const [u] = await db
          .insert(users)
          .values({
            householdId: house.id,
            email: `${name}-${run}@example.test`,
            displayName: name,
            role,
            passwordHash: old,
            totpEnabled: true,
            totpSecretEncrypted: "v1:unreadable",
            totpLastStep: 5,
            totpRecoveryCodes: [{ hash: "x", usedAt: null }],
          })
          .returning();
        const soon = new Date(Date.now() + 86_400_000);
        for (let i = 0; i < 2; i++) await db.insert(sessions).values({ userId: u.id, tokenHash: `${run}-${name}-${i}`, expiresAt: soon });
        await db.insert(aiAccessTokens).values({ householdId: house.id, userId: u.id, name: "Test", tokenHash: `${run}-${name}`, hint: "dm_x", expiresAt: soon });
        await db.insert(passkeys).values({ householdId: house.id, userId: u.id, credentialId: `${run}-${name}`, publicKey: "x", rpId: "localhost", name: "Test" });
        return u;
      };
      const [ann, ben] = [await person("ann", "owner"), await person("ben", "member")];
      const here = async () => (await peopleToReset(db)).filter((p) => p.householdId === house.id);
      assert.deepEqual((await here()).map((p) => [p.name, p.role, p.twoFactor, p.passkeys]), [["ann", "owner", true, 1], ["ben", "member", true, 1]]);
      const row = async (id: string) => (await db.query.users.findFirst({ where: eq(users.id, id) }))!;
      const left = async (id: string) => [
        (await db.select().from(sessions).where(eq(sessions.userId, id))).length,
        (await db.select().from(aiAccessTokens).where(eq(aiAccessTokens.userId, id))).length,
        (await db.select().from(passkeys).where(eq(passkeys.userId, id))).length,
      ];
      const tries = (key: string) => reserveLoginAttempt(key, { ip: `ip-${run}-${key}`, peer });
      for (const u of [ann, ben]) for (const key of [u.email, `2fa:${u.email}`]) for (let i = 0; i < 5; i++) await tries(key);
      for (const u of [ann, ben]) assert.equal((await tries(u.email)).allowed, false, "locked by the wrong tries");

      // One that isn't strong enough changes nothing, whoever calls it.
      await assert.rejects(setForgottenPassword(db, ann.id, "short"), /at least 12/);
      await assert.rejects(setForgottenPassword(db, randomUUID(), "Quiet-Meadow-58-kites"), /isn't here/);
      assert.equal((await row(ann.id)).passwordHash, old);
      assert.deepEqual(await left(ann.id), [2, 1, 1]);

      assert.deepEqual(await setForgottenPassword(db, ann.id, "Quiet-Meadow-58-kites"), { sessions: 2, aiTokens: 1, twoFactorOff: false });
      let now = await row(ann.id);
      assert.equal(await verifyPassword("Quiet-Meadow-58-kites", now.passwordHash), true);
      assert.equal(await verifyPassword("Old-Harbor-17-lights", now.passwordHash), false);
      assert.ok(now.passwordChangedAt);
      assert.deepEqual([now.totpEnabled, now.totpSecretEncrypted, now.totpRecoveryCodes.length], [true, "v1:unreadable", 1], "two-factor stays");
      assert.deepEqual(await left(ann.id), [0, 0, 1]);
      for (const key of [ann.email, `2fa:${ann.email}`]) assert.equal((await tries(key)).allowed, true, "in at once");

      assert.deepEqual(await setForgottenPassword(db, ann.id, "Silver-Canoe-31-maps", { turnOffTwoFactor: true }), { sessions: 0, aiTokens: 0, twoFactorOff: true });
      now = await row(ann.id);
      assert.deepEqual([now.totpEnabled, now.totpSecretEncrypted, now.totpLastStep, now.totpRecoveryCodes], [false, null, null, []]);

      // The other person: nothing of theirs moved, and they are still held up by their own tries.
      assert.deepEqual(await row(ben.id), ben);
      assert.deepEqual(await left(ben.id), [2, 1, 1]);
      assert.equal((await tries(ben.email)).allowed, false);
    } finally {
      await db.delete(loginAttempts).where(inArray(loginAttempts.peerAddress, [peer]));
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("the household's Paperless servers: two added at once both stay, twenty at most, and one can be taken away", async () => {
    const { eq } = await import("drizzle-orm");
    const { households } = await import("@/lib/db/schema");
    const { allowPaperlessServer, forbidPaperlessServer } = await import("@/lib/paperless/allowed");
    const [house] = await db.insert(households).values({ name: "Test Paperless household" }).returning();
    const allow = (server: string) => db.transaction((tx) => allowPaperlessServer(tx, house.id, server));
    const list = async () => (await db.query.households.findFirst({ where: eq(households.id, house.id) }))!.paperlessAddresses;
    try {
      assert.deepEqual(house.paperlessAddresses, []);
      assert.deepEqual(await Promise.all([allow("http://a.example.test"), allow("http://b.example.test"), allow("http://a.example.test")]), [true, true, true]);
      assert.deepEqual((await list()).sort(), ["http://a.example.test", "http://b.example.test"]);
      await db.transaction((tx) => forbidPaperlessServer(tx, house.id, "http://a.example.test"));
      assert.deepEqual(await list(), ["http://b.example.test"]);
      for (let i = 1; i < 20; i++) assert.equal(await allow(`http://${i}.example.test`), true);
      assert.equal(await allow("http://one-more.example.test"), false);
      assert.equal(await allow("http://b.example.test"), true, "one already there is fine");
      assert.equal((await list()).length, 20);
    } finally {
      await db.delete(households).where(eq(households.id, house.id));
    }
  });

  test("what follows a saved change never fails it: both steps are tried and logged", async (t) => {
    const { afterLedgerSave } = await import("@/lib/finance/after-save");
    const log = t.mock.method(console, "error", () => undefined);
    // Ids the database refuses to read, so each step throws before it writes anything.
    assert.equal(await afterLedgerSave("no-uuid", ["no-uuid"], "2026-01-01"), 0);
    assert.equal(log.mock.callCount(), 2);
    assert.equal(await afterLedgerSave("no-uuid", [], null), 0);
    assert.equal(log.mock.callCount(), 2);
  });

  test("ledger integrity: the new rules hit, and separate statements' identical rows aren't doubles", async () => {
    const { eq } = await import("drizzle-orm");
    const { importBatches, transactions, transactionSplits } = await import("@/lib/db/schema");
    const { runLedgerIntegrity } = await import("@/lib/books/ledger-integrity");
    await inRollback(async (tx) => {
      const counts = async () => {
        const report = (await runLedgerIntegrity(tx)).find((r) => r.householdId === householdId)!;
        return new Map(report.checks.map((c) => [c.id, c.count]));
      };
      const base = await counts();
      const row = (extra: Partial<typeof transactions.$inferInsert>) => ({
        householdId,
        accountId: accountIds[0],
        externalId: `test:${randomUUID()}`,
        date: "2026-01-24",
        amountCents: -1234,
        rawDescription: "TEST ROW",
        payee: "Test",
        ...extra,
      });

      // A split with one part.
      const [lone] = await tx.insert(transactions).values(row({ isSplit: true })).returning();
      await tx.insert(transactionSplits).values({ transactionId: lone.id, categoryId, amountCents: -1234, sortOrder: 0 });

      // A linked pair whose inflow is still pending.
      const [out] = await tx.insert(transactions).values(row({ amountCents: -500 })).returning();
      const [inflow] = await tx
        .insert(transactions)
        .values(row({ accountId: accountIds[1], amountCents: 500, status: "pending", isTransfer: true, transferPairId: out.id }))
        .returning();
      await tx.update(transactions).set({ isTransfer: true, transferPairId: inflow.id }).where(eq(transactions.id, out.id));

      // The same purchase in two statements that closed a month apart: two purchases.
      const batch = async (closing: string) =>
        (await tx.insert(importBatches).values({ householdId, userId: ownerId, kind: "csv", fileName: "test.pdf", details: { closing } }).returning())[0].id;
      const jan = await batch("2026-01-25");
      const feb = await batch("2026-02-25");
      const dup = { rawDescription: "TEST DOUBLE", amountCents: -4321 };
      await tx.insert(transactions).values(row({ ...dup, externalId: `csv:test-${randomUUID()}`, importBatchId: jan }));
      await tx.insert(transactions).values(row({ ...dup, externalId: `csv:test-${randomUUID()}`, importBatchId: feb }));
      const between = await counts();
      assert.equal(between.get("split-parts-shape"), (base.get("split-parts-shape") ?? 0) + 1);
      assert.equal(between.get("transfer-pair-state"), (base.get("transfer-pair-state") ?? 0) + 1);
      assert.equal(between.get("imported-twice"), base.get("imported-twice") ?? 0, "separate statements");

      // The same statement imported again (closings two days apart) is a double.
      const again = await batch("2026-01-27");
      await tx.insert(transactions).values(row({ ...dup, externalId: `csv:test-${randomUUID()}`, importBatchId: again }));
      const after = await counts();
      assert.equal(after.get("imported-twice"), (base.get("imported-twice") ?? 0) + 1);
    });
  });
});
