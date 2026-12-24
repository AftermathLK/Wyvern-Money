/**
 * The app's own actions, called as one household member or another against a real PostgreSQL 16 with the migrations applied (no
 * demo data needed): what a person presses, and what the others then see. Runs only when DM_TEST_DATABASE_URL names a scratch
 * database, like `hardening.db.test.ts`:
 *   DM_TEST_DATABASE_URL=postgres://…/scratch npx tsx --test src/lib/db/actions.db.test.ts
 * Every test makes a household of its own and deletes it. Banks, the network, page refreshes and the session are stand-ins;
 * everything between them is the real code. Never point it at real data.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import type { AuthContext, SessionUser } from "@/lib/auth/access";
import type { ImportTxRow } from "@/lib/import/csv";
import type { NormalizedTransaction } from "@/lib/providers/types";

const url = process.env.DM_TEST_DATABASE_URL?.trim();
const skip = url ? false : "set DM_TEST_DATABASE_URL to a scratch database to run";
if (url) process.env.DATABASE_URL = url;
process.env.APP_ENCRYPTION_KEY ||= "test key for a scratch database only, 32+ characters";

const load = createRequire(__filename);
/** Puts something else in a module's place, for everything loaded after it. */
function stand(id: string, exports: object) {
  const filename = load.resolve(id);
  load.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeJS.Module;
}

type S = typeof import("@/lib/db/schema");
type Account = S["accounts"]["$inferSelect"];
type Level = "editor" | "viewer";
let db: typeof import("@/lib/db").db;
let s: S;
let access: typeof import("@/lib/auth/access");
let A: typeof import("@/lib/actions/accounts");
let C: typeof import("@/lib/actions/connections");
let I: typeof import("@/lib/actions/imports");
let M: typeof import("@/lib/actions/manual-transactions");
let R: typeof import("@/lib/actions/rules");
let Tr: typeof import("@/lib/actions/transactions");
let demo: typeof import("@/lib/providers/demo").demoAdapter;
let runConnectionSync: typeof import("@/lib/providers/sync-engine").runConnectionSync;
let day: (n: number) => string;

let house: S["households"]["$inferSelect"];
/** Whoever is signed in. */
let me: SessionUser;
const as = (user: SessionUser): AuthContext => access.systemAuthFor(user);

async function person(name: string, role: "owner" | "admin" | "member" = "member") {
  const [u] = await db.insert(s.users).values({ householdId: house.id, role, email: `${randomUUID()}@example.test`, displayName: name }).returning();
  return access.toSessionUser(u);
}

interface AccountOptions {
  provider?: "manual" | "demo";
  cents?: number;
  accountClass?: "checking" | "savings" | "credit_card" | "investment";
  /** Shared with these people. */
  shared?: [SessionUser, Level][];
  currency?: string;
  owner?: SessionUser;
}
async function account({ provider = "manual", cents = 10_000, accountClass = "checking", shared, currency = "USD", owner = me }: AccountOptions = {}): Promise<Account> {
  const [conn] = await db.insert(s.connections).values({ householdId: house.id, userId: owner.id, provider, displayName: "Test" }).returning();
  const [a] = await db
    .insert(s.accounts)
    .values({
      householdId: house.id, createdByUserId: owner.id, connectionId: conn.id, provider, externalId: randomUUID(), name: "Test", accountClass, currency,
      currentBalanceCents: cents, balanceUpdatedAt: new Date(`${day(-2)}T12:00Z`), visibility: shared ? "shared" : "personal",
    })
    .returning();
  await db.insert(s.accountMembers).values([
    { accountId: a.id, userId: owner.id, accessLevel: "owner" as const },
    ...(shared ?? []).map(([u, accessLevel]) => ({ accountId: a.id, userId: u.id, accessLevel })),
  ]);
  return a;
}
const rowsOf = (a: { id: string }) => db.select().from(s.transactions).where(eq(s.transactions.accountId, a.id)).orderBy(s.transactions.date, s.transactions.amountCents);
const levelOf = async (user: SessionUser, a: { id: string }) => (await access.getAccountAccess(as(user), a.id).catch(() => null))?.accessLevel ?? null;

async function ok<T>(answer: Promise<{ ok: true; data: T } | { ok: false; error: string }>): Promise<T> {
  const r = await answer;
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.data;
}
async function refused(answer: Promise<{ ok: boolean }>, why: RegExp) {
  const r = (await answer) as { ok: boolean; error?: string };
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", why);
}

const bank = (externalId: string, amountCents: number, more: Partial<NormalizedTransaction> = {}): Omit<NormalizedTransaction, "accountExternalId"> => ({
  externalId, amountCents, date: day(-5), description: "Cedar Shop", pending: false, currency: "USD", raw: {}, ...more,
});
/** One sync of an account's connection in which the bank says this. */
/** What the next sync answers, as it comes from the adapter. */
const answers = (r: Partial<import("@/lib/providers/types").SyncResult>) => {
  demo.syncConnection = async () => ({ accounts: [], holdings: [], warnings: [], transactions: [], ...r });
};
async function sync(a: Account, says: ReturnType<typeof bank>[], removed: string[] = []) {
  demo.syncConnection = async () => ({
    accounts: [], holdings: [], warnings: [], removedTransactionExternalIds: removed, transactions: says.map((t) => ({ ...t, accountExternalId: a.externalId })),
  });
  const r = await runConnectionSync(a.connectionId!, { trigger: "manual", userId: me.id });
  assert.equal(r.status, "success", r.message ?? undefined);
}
const fileRow = (a: { id: string }, amountCents: number, d = -5, description = "Cedar Shop"): ImportTxRow => ({
  accountId: a.id, date: day(d), description, amountCents, categoryId: null, categoryText: null, notes: null,
});
type ImportInput = Parameters<typeof import("@/lib/actions/imports").commitTransactionsImportAction>[0];
const importRows = (rows: ImportTxRow[], more: Partial<ImportInput> = {}) =>
  ok(I.commitTransactionsImportAction({ importId: randomUUID(), fileName: "test.csv", totalRows: rows.length, rows, ...more }));

// ---- balances of an account kept by hand, day by day (n = days from today, so below zero) ----
/** The nightly copy of every account's balance. */
let night: (n: number) => Promise<unknown>;
/** A balance typed on that day. */
let type_: (a: Account, n: number, cents: number) => Promise<void>;
/** What else the browser and the proxy before the app send. */
let sent: Record<string, string> = {};
/** Passwords hashed so far: slow work, on purpose. */
let hashed = 0;
/** What a bank's statement email said, closing that day. */
let emailed: (a: Account, n: number, cents: number) => Promise<unknown>;
/** The current balance, and each recorded day's with where it came from. */
let balancesOf: (a: Account) => Promise<Record<string, number | string>>;
const nights = async (from: number, to: number) => {
  for (let n = from; n <= to; n++) await night(n);
};
const entry = (a: Account, n: number, cents: number) =>
  ok(M.addTransactionAction({ entryId: randomUUID(), accountId: a.id, date: day(n), amount: (Math.abs(cents) / 100).toFixed(2), direction: cents < 0 ? "out" : "in", payee: "Test", categoryId: null, notes: null }));
/** A PDF statement with these printed balances (checking: as stored), its rows if any. Gives the import's id. */
const statement = async (a: Account, opening: [number, number] | null, closing: [number, number], rows: ImportTxRow[] = []) => {
  const at = ([n, cents]: [number, number]) => ({ date: day(n), balanceCents: cents });
  return (await importRows(rows, { fileName: "test.pdf", totalRows: rows.length, statement: { accountId: a.id, opening: opening && at(opening), closing: at(closing) } })).batchId;
};
const balanceFile = async (a: Account, ...points: [number, number][]) => {
  await ok(I.commitBalancesImportAction({ accountId: a.id, rows: points.map(([n, cents]) => ({ date: day(n), balanceCents: cents })), mode: "replace", fileName: "balances.csv", totalRows: points.length }));
  const all = await db.select().from(s.importBatches).where(and(eq(s.importBatches.accountId, a.id), eq(s.importBatches.kind, "balances")));
  return all.sort((x, y) => +y.createdAt - +x.createdAt)[0].id;
};
const undo = (id: string) => ok(I.undoImportAction({ id }));
const merge = (kept: Account, feed: Account) => ok(A.mergeAccountsAction({ keepId: kept.id, mergeIds: [feed.id] }));

describe("actions, as one member or another", { skip }, () => {
  before(() => {
    stand("server-only", {});
    stand("next/cache", { revalidatePath() {} });
    stand("next/navigation", {
      unstable_rethrow() {},
      redirect: (to: string) => {
        throw new Error(`went to ${to}`);
      },
    });
    // Every request from an address of its own, so no test runs into another's wrong tries.
    stand("next/headers", { headers: async () => new Headers({ "x-forwarded-for": `test-${randomUUID()}`, ...sent }), cookies: async () => ({ get() {}, set() {} }) });
    const passwords = load("@/lib/auth/password") as typeof import("@/lib/auth/password");
    stand("@/lib/auth/password", {
      ...passwords,
      hashPassword: (p: string) => {
        hashed++;
        return passwords.hashPassword(p);
      },
    });
    stand("@/lib/notify/jobs", { afterSyncAlerts() {} });
    stand("@/lib/ai/categorizer", { async reviewWithAiAfterSync() {} });
    globalThis.fetch = async () => {
      throw new Error("no network in these tests");
    };
    ({ db } = load("@/lib/db") as typeof import("@/lib/db"));
    s = load("@/lib/db/schema") as S;
    access = load("@/lib/auth/access") as typeof access;
    stand("@/lib/auth/dal", {
      ...access,
      requireSession: async () => as(me),
      getSession: async () => as(me),
      requireRole: async (roles: string[]) => {
        if (!roles.includes(me.role)) throw new access.AuthorizationError();
        return as(me);
      },
      getHousehold: async () => house,
      getAuth: async () => as(me),
      getPendingMfaSession: async () => {
        const [user] = await db.select().from(s.users).where(eq(s.users.id, me.id));
        return { user, session: { id: randomUUID() } };
      },
    });
    A = load("@/lib/actions/accounts") as typeof A;
    C = load("@/lib/actions/connections") as typeof C;
    I = load("@/lib/actions/imports") as typeof I;
    M = load("@/lib/actions/manual-transactions") as typeof M;
    const { sql } = load("drizzle-orm") as typeof import("drizzle-orm");
    const snapshots = load("@/lib/providers/snapshots") as typeof import("@/lib/providers/snapshots");
    const { recordBalance } = load("@/lib/finance/entry-balance") as typeof import("@/lib/finance/entry-balance");
    night = (n) => snapshots.captureMissingSnapshots(db, house.id, day(n));
    type_ = async (a, n, cents) => {
      await db.update(s.accounts).set({ currentBalanceCents: cents }).where(eq(s.accounts.id, a.id));
      await snapshots.upsertAccountSnapshot(db, a.id, day(n), cents, "manual");
    };
    emailed = (a, n, cents) => db.transaction((tx) => recordBalance(tx, a.id, day(n), cents, "email"));
    balancesOf = async (a) => {
      const [{ c }] = await db.select({ c: s.accounts.currentBalanceCents }).from(s.accounts).where(eq(s.accounts.id, a.id));
      const rows = await db.execute<{ d: string; c: string; s: string }>(sql`
        select (snapshot_date - ${day(0)}::date)::text as d, balance_cents::text as c, source as s from account_balance_snapshots
        where account_id = ${a.id}::uuid and source <> 'derived' order by snapshot_date`);
      return { current: c, ...Object.fromEntries(rows.map((r) => [r.d, `${r.c} ${r.s}`])) } as Record<string, number | string>;
    };
    R = load("@/lib/actions/rules") as typeof R;
    Tr = load("@/lib/actions/transactions") as typeof Tr;
    demo = (load("@/lib/providers/demo") as typeof import("@/lib/providers/demo")).demoAdapter;
    ({ runConnectionSync } = load("@/lib/providers/sync-engine") as typeof import("@/lib/providers/sync-engine"));
    const dates = load("@/lib/dates") as typeof import("@/lib/dates");
    day = (n) => dates.addDays(dates.todayISO("UTC"), n);
  });
  after(async () => {
    await (globalThis as unknown as { __wyvernSql?: { end(o: object): Promise<void> } }).__wyvernSql?.end({ timeout: 5 });
  });

  /** A household of its own, its owner signed in, deleted afterwards. */
  const scenario = (name: string, fn: (owner: SessionUser) => Promise<void>) =>
    test(name, async () => {
      [house] = await db.insert(s.households).values({ name: "Test actions household", timezone: "UTC" }).returning();
      try {
        me = await person("Ann", "owner");
        await fn(me);
      } finally {
        const { sql } = load("drizzle-orm") as typeof import("drizzle-orm");
        await db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('dm.lock', 'off', true)`);
          await tx.delete(s.households).where(eq(s.households.id, house.id));
        });
      }
    });

  // ---- signing in and what takes a password ----------------------------------------------------

  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const newPerson = { displayName: "Dana", email: "dana@example.test", password: "Long-enough-9-words", confirmPassword: "Long-enough-9-words" };

  scenario("a form anyone may send hashes no password it has no use for", async () => {
    const Auth = load("@/lib/actions/auth") as typeof import("@/lib/actions/auth");
    const Invites = load("@/lib/actions/invites") as typeof import("@/lib/actions/invites");
    const { sha256Hex } = load("@/lib/crypto") as typeof import("@/lib/crypto");
    const before = hashed;
    assert.match((await Auth.setupHouseholdAction({}, form({ ...newPerson, householdName: "Other" }))).error ?? "", /already set up/);
    const token = randomUUID().replaceAll("-", "");
    const accept = () => Invites.acceptInviteAction({}, form({ ...newPerson, email: `dana-${token.slice(0, 8)}@example.test`, token }));
    assert.match((await accept()).error ?? "", /no longer valid/);
    assert.equal(hashed, before);
    await db.insert(s.inviteTokens).values({ householdId: house.id, tokenHash: sha256Hex(token), role: "member", createdByUserId: me.id, expiresAt: new Date(Date.now() + 60_000) });
    await assert.rejects(accept, /went to \/overview/);
    assert.equal(hashed, before + 1);
    assert.match((await accept()).error ?? "", /no longer valid/, "once");
    assert.equal(hashed, before + 1);
  });

  scenario("an invite link is as good as the person who made it", async (ann) => {
    const Invites = load("@/lib/actions/invites") as typeof import("@/lib/actions/invites");
    const { setMemberActiveAction, setMemberRoleAction } = load("@/lib/actions/household") as typeof import("@/lib/actions/household");
    const { inviteProblem } = load("@/lib/auth/members") as typeof import("@/lib/auth/members");
    const { sha256Hex } = load("@/lib/crypto") as typeof import("@/lib/crypto");
    const ben = await person("Ben", "admin");
    const linkOf = async (by: SessionUser) => {
      me = by;
      const { url } = await ok(Invites.createInviteAction({ role: "member", expiresInHours: 168 }));
      me = ann;
      return sha256Hex(url.split("/").at(-1)!);
    };
    const opens = async (hash: string) => (await inviteProblem(db, hash)) === null;
    const unused = async () => (await db.select().from(s.inviteTokens).where(eq(s.inviteTokens.householdId, house.id))).length;
    const [hers, his] = [await linkOf(ann), await linkOf(ben)];
    assert.deepEqual([await opens(hers), await opens(his)], [true, true]);
    await ok(setMemberActiveAction({ userId: ben.id, active: false }));
    assert.deepEqual([await opens(hers), await opens(his)], [true, false], "deactivated");
    await ok(setMemberActiveAction({ userId: ben.id, active: true }));
    assert.equal(await opens(his), false, "it doesn't come back with them");
    const next = await linkOf(ben);
    await ok(setMemberRoleAction({ userId: ben.id, role: "member" }));
    assert.deepEqual([await opens(hers), await opens(next), await unused()], [true, false, 1], "no longer an admin");
    // However somebody stopped being one: the link itself asks too.
    const [late] = await db.insert(s.inviteTokens).values({ householdId: house.id, tokenHash: randomUUID(), role: "member", createdByUserId: ben.id, expiresAt: new Date(Date.now() + 60_000) }).returning();
    assert.equal(await opens(late.tokenHash), false);
  });

  scenario("after the server's encryption key changed, recovery codes still sign in and confirm, and codes say why they can't", async (ann) => {
    const Auth = load("@/lib/actions/auth") as typeof import("@/lib/actions/auth");
    const { confirmPasswordAndCode } = load("@/lib/auth/reauth") as typeof import("@/lib/auth/reauth");
    const { hashPassword } = load("@/lib/auth/password") as typeof import("@/lib/auth/password");
    const { encryptString } = load("@/lib/crypto") as typeof import("@/lib/crypto");
    const { generateRecoveryCodes } = load("@/lib/auth/totp") as typeof import("@/lib/auth/totp");
    const { plain, hashed: codes } = generateRecoveryCodes(3);
    await db
      .update(s.users)
      .set({ passwordHash: await hashPassword("right one"), totpEnabled: true, totpSecretEncrypted: encryptString("SECRET", "some other key's"), totpRecoveryCodes: codes })
      .where(eq(s.users.id, ann.id));
    const confirm = (password: string, code: string) => confirmPasswordAndCode(ann.id, { password, code });
    await assert.rejects(confirm("wrong", plain[0]), /Password is incorrect/);
    await assert.rejects(confirm("right one", "123456"), /encryption key has changed .* recovery codes/);
    await confirm("right one", plain[0]);
    await assert.rejects(confirm("right one", plain[0]), /recovery code/, "each works once");

    const signIn = (mode: string, code: string) => Auth.verifyTwoFactorAction({}, form({ mode, code }));
    assert.match((await signIn("totp", "123456")).error ?? "", /encryption key has changed/);
    assert.match((await signIn("recovery", plain[0])).error ?? "", /invalid or already used/);
    await assert.rejects(signIn("recovery", plain[1]), /went to \/overview/);
  });

  scenario("letting the proxy sign people in takes the owner's password; stopping it doesn't", async (ann) => {
    const { setTrustedProxyEnabledAction: set } = load("@/lib/actions/security") as typeof import("@/lib/actions/security");
    const { hashPassword } = load("@/lib/auth/password") as typeof import("@/lib/auth/password");
    const { TRUSTED_PROXY_SETTING } = load("@/lib/auth/trusted-proxy") as typeof import("@/lib/auth/trusted-proxy");
    const stored = async () => (await db.select().from(s.systemSettings).where(eq(s.systemSettings.key, TRUSTED_PROXY_SETTING))).at(0);
    const [usual, secret] = [await stored(), process.env.TRUSTED_PROXY_SECRET];
    process.env.TRUSTED_PROXY_SECRET = "a-secret-only-for-this-test";
    try {
      await db.update(s.users).set({ passwordHash: await hashPassword("right one") }).where(eq(s.users.id, ann.id));
      await ok(set({ enabled: false }));
      await refused(set({ enabled: true }), /Password is incorrect/);
      await refused(set({ enabled: true, password: "wrong" }), /Password is incorrect/);
      assert.equal((await stored())?.value, false);
      await ok(set({ enabled: true, password: "right one" }));
      assert.equal((await stored())?.value, true);
      me = await person("Ben", "admin");
      await refused(set({ enabled: false }), /./);
      assert.equal((await stored())?.value, true);
      me = ann;
      await ok(set({ enabled: false }));
      assert.equal((await stored())?.value, false);
    } finally {
      await db.delete(s.systemSettings).where(eq(s.systemSettings.key, TRUSTED_PROXY_SETTING));
      if (usual) await db.insert(s.systemSettings).values(usual);
      if (secret === undefined) delete process.env.TRUSTED_PROXY_SECRET;
      else process.env.TRUSTED_PROXY_SECRET = secret;
    }
  });

  test("the sign-in cookie is for https only once the browser is on https, said by the proxy or by the page", async () => {
    const { shouldUseSecureCookie } = load("@/lib/auth/session") as typeof import("@/lib/auth/session");
    const usual = process.env.COOKIE_SECURE;
    const secure = async (h: Record<string, string>) => {
      sent = h;
      return shouldUseSecureCookie();
    };
    try {
      process.env.COOKIE_SECURE = "auto";
      assert.equal(await secure({ "x-forwarded-proto": "https" }), true);
      assert.equal(await secure({ "x-forwarded-proto": "http", origin: "https://money.example.test" }), true);
      assert.equal(await secure({ "x-forwarded-proto": "http", origin: "http://192.0.2.10:3030" }), false);
      assert.equal(await secure({}), false);
      process.env.COOKIE_SECURE = "false";
      assert.equal(await secure({ origin: "https://money.example.test" }), false);
    } finally {
      sent = {};
      if (usual === undefined) delete process.env.COOKIE_SECURE;
      else process.env.COOKIE_SECURE = usual;
    }
  });

  // ---- many rows, and notes two people write ----------------------------------------------------

  scenario("a change to many rows is for all of them or none", async (ann) => {
    const ben = await person("Ben");
    const [open, looking] = [await account({ provider: "demo", shared: [[ben, "editor"]] }), await account({ provider: "demo", shared: [[ben, "viewer"]] })];
    const add = async (a: Account, n: number) =>
      (await db.insert(s.transactions).values(Array.from({ length: n }, () => ({ householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(-3), amountCents: -500, currency: "USD", rawDescription: "Cedar Shop", payee: "Cedar Shop", needsReview: true }))).returning({ id: s.transactions.id })).map((r) => r.id);
    const [many, viewed] = [await add(open, 500), await add(looking, 1)];
    const waiting = async () => (await db.select().from(s.transactions).where(and(eq(s.transactions.householdId, house.id), eq(s.transactions.needsReview, true)))).length;
    me = ben;
    await refused(Tr.markReviewedAction({ ids: [...many.slice(1), ...viewed] }), /./);
    await refused(Tr.markReviewedAction({ ids: [...many.slice(1), randomUUID()] }), /./);
    assert.equal(await waiting(), 501);
    assert.equal((await ok(Tr.markReviewedAction({ ids: [...many, many[0]].slice(1) }))).updated, 500);
    assert.equal(await waiting(), 1);
    me = ann;
    assert.equal((await ok(Tr.markReviewedAction({ ids: viewed }))).updated, 1);
  });

  scenario("notes and tags: only what was changed is saved, and not over somebody else's", async (ann) => {
    const ben = await person("Ben");
    const a = await account({ provider: "demo", shared: [[ben, "editor"]] });
    const [tx] = await db.insert(s.transactions).values({ householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(-3), amountCents: -500, currency: "USD", rawDescription: "Cedar Shop", payee: "Cedar Shop", notes: "old", tags: ["trip"] }).returning();
    const now = async () => {
      const [r] = await db.select().from(s.transactions).where(eq(s.transactions.id, tx.id));
      return [r.notes, r.tags];
    };
    const shown = { notes: "old", tags: ["trip"] };
    // Both have it open; Ben writes a note, Ann a tag: both stay.
    me = ben;
    await ok(Tr.updateTransactionAction({ id: tx.id, notes: "from Ben", shown }));
    me = ann;
    await ok(Tr.updateTransactionAction({ id: tx.id, tags: ["Trip", "gift"], shown }));
    assert.deepEqual(await now(), ["from Ben", ["trip", "gift"]]);
    // Ann's note was written over the old one.
    await refused(Tr.updateTransactionAction({ id: tx.id, notes: "from Ann", shown }), /changed these notes or tags since/);
    await refused(Tr.updateTransactionAction({ id: tx.id, tags: [], shown }), /changed these notes or tags since/);
    assert.deepEqual(await now(), ["from Ben", ["trip", "gift"]]);
    // The same save again, after a lost answer; and opened again.
    await ok(Tr.updateTransactionAction({ id: tx.id, tags: ["trip", "gift"], shown }));
    await ok(Tr.updateTransactionAction({ id: tx.id, notes: "from both", shown: { notes: "from Ben", tags: ["trip", "gift"] } }));
    assert.deepEqual(await now(), ["from both", ["trip", "gift"]]);
  });

  scenario("the scheduled quotes ask Yahoo for nothing until somebody invests", async () => {
    const { scheduledSymbols } = load("@/lib/market/quotes") as typeof import("@/lib/market/quotes");
    const { BENCHMARK_SYMBOLS } = load("@/lib/finance/benchmarks") as typeof import("@/lib/finance/benchmarks");
    // Other households left in this scratch database count too: then only what this one adds can be told.
    const asked = async () => [...new Set(await scheduledSymbols())].sort();
    const others = await asked();
    if (!(await db.select().from(s.holdings).limit(1)).length && !(await db.select().from(s.accounts)).some((a) => /investment|retirement/.test(a.accountClass))) assert.deepEqual(others, []);
    await account();
    assert.deepEqual(await asked(), others);
    const fund = await account({ provider: "demo" });
    await db.update(s.accounts).set({ accountClass: "retirement" }).where(eq(s.accounts.id, fund.id));
    const compared = [...new Set([...others, ...BENCHMARK_SYMBOLS])].sort();
    assert.deepEqual(await asked(), compared);
    await db.insert(s.holdings).values({ accountId: fund.id, securityKey: "TESTX", ticker: "TESTX", name: "Test fund", quantity: "1", marketValueCents: 100, currency: "USD" });
    assert.deepEqual(await asked(), ["TESTX", ...compared].sort());
  });

  // ---- who sees a merged feed ------------------------------------------------------------------

  scenario("a member the kept account was never shared with doesn't get into its feed, merged, unmerged or shown instead", async () => {
    const ben = await person("Ben");
    const casey = await person("Casey");
    const pair = async () => {
      const feed = await account({ provider: "demo", shared: [[ben, "editor"], [casey, "editor"]] });
      const kept = await account({ provider: "demo", shared: [[casey, "viewer"]] });
      await sync(feed, [bank("f", -1000)]);
      await sync(kept, [bank("k", -1000)]);
      await merge(kept, feed);
      assert.deepEqual([await levelOf(ben, feed), await levelOf(casey, feed)], [null, "viewer"], "at once, so nobody syncs through it either");
      await assert.rejects(access.requireConnectionAccess(as(casey), feed.connectionId!, "editor"));
      await db.update(s.transactions).set({ notes: "private" }).where(eq(s.transactions.accountId, kept.id));
      return { feed, kept };
    };
    const one = await pair();
    await ok(A.unmergeAccountAction({ accountId: one.feed.id }));
    assert.deepEqual((await rowsOf(one.feed)).map((r) => r.notes), ["private"]);
    assert.deepEqual([await levelOf(ben, one.feed), await levelOf(casey, one.feed)], [null, "viewer"]);

    // Shown in the kept account's place, by hand or because that one's connection goes: shared with whom that one was.
    const two = await pair();
    await db.insert(s.accountMembers).values({ accountId: two.feed.id, userId: ben.id, accessLevel: "editor" }); // as left by an older version
    await ok(C.deleteConnectionAction({ connectionId: two.kept.connectionId! }));
    assert.equal((await rowsOf(two.feed)).length, 1);
    assert.deepEqual([await levelOf(ben, two.feed), await levelOf(casey, two.feed), await levelOf(me, two.feed)], [null, "viewer", "owner"]);
  });

  scenario("a member turned into a viewer is one of the feeds behind the account too", async () => {
    const ben = await person("Ben");
    const feed = await account({ provider: "demo", shared: [[ben, "editor"]] });
    const kept = await account({ provider: "demo", shared: [[ben, "editor"]] });
    await merge(kept, feed);
    assert.equal(await levelOf(ben, feed), "editor");
    await ok(A.setAccountMemberLevelAction({ accountId: kept.id, userId: ben.id, level: "viewer" }));
    assert.equal(await levelOf(ben, feed), "viewer");
    await refused(A.setAccountMemberLevelAction({ accountId: feed.id, userId: ben.id, level: "editor" }), /follows its sharing/);
  });

  // ---- family rules ----------------------------------------------------------------------------

  const clinic = { name: "Clinic", scope: "family" as const, isEnabled: true, stopProcessing: false, conditions: { payee: { op: "contains" as const, value: "clinic" } }, actions: { setExcluded: true } };

  scenario("a family rule another member switches on, or moves, no longer runs on its author's private account", async (ann) => {
    const ben = await person("Ben", "admin");
    const mine = await account({ provider: "demo" });
    const ours = await account({ provider: "demo", shared: [[ben, "editor"]] });
    let n = 0;
    /** Whether the rule takes a new visit out of the totals: on Ann's own account, and on the shared one. */
    const runsOn = async () => {
      me = ann;
      const out: boolean[] = [];
      for (const a of [mine, ours]) {
        await sync(a, [bank(`t${++n}`, -1000 - n, { description: "TEST CLINIC" })]);
        out.push((await rowsOf(a)).find((r) => r.externalId === `t${n}`)!.isExcluded);
      }
      return out;
    };
    const { id: guard } = await ok(R.saveRuleAction({ ...clinic, name: "First", stopProcessing: true, conditions: { payee: { op: "contains", value: "unrelated" } } }));
    const { id } = await ok(R.saveRuleAction(clinic));
    assert.deepEqual(await runsOn(), [true, true]);
    await ok(R.setRuleEnabledAction({ id, enabled: false }));
    await ok(R.setRuleEnabledAction({ id, enabled: true }));
    assert.deepEqual(await runsOn(), [true, true], "its author may switch it off and on");
    for (const switchedOn of [() => R.setRuleEnabledAction({ id, enabled: true }), () => R.saveRuleAction({ ...clinic, id, name: "Renamed" })]) {
      me = ann;
      await ok(R.saveRuleAction({ ...clinic, id, actions: { setExcluded: true, markReviewed: true } }));
      await ok(R.saveRuleAction({ ...clinic, id, isEnabled: false }));
      assert.deepEqual(await runsOn(), [false, false]);
      me = ben;
      await ok(switchedOn());
      assert.deepEqual(await runsOn(), [false, true]);
    }
    // Ann takes it back by saving it as hers; Ben switching it off changes nothing about that, moving it ahead of another does.
    await ok(R.saveRuleAction({ ...clinic, id, actions: { setExcluded: true, markReviewed: true } }));
    await ok(R.saveRuleAction({ ...clinic, id }));
    assert.deepEqual(await runsOn(), [true, true]);
    me = ben;
    await ok(R.saveRuleAction({ ...clinic, id, name: "Only a name" }));
    assert.deepEqual(await runsOn(), [true, true], "a new name is no change of what it does");
    me = ben;
    await ok(R.moveRuleAction({ id, direction: "up" }));
    assert.deepEqual(await runsOn(), [false, true]);
    assert.equal((await db.select().from(s.rules).where(eq(s.rules.id, guard)))[0].writtenByUserId, ann.id);
  });

  scenario("a private account a family rule names is never listed, counted or hinted at for the others", async (ann) => {
    const { getRulesPageData } = load("@/lib/data/rules") as typeof import("@/lib/data/rules");
    const ben = await person("Ben", "admin");
    const seenBy = async (user: SessionUser) => (await getRulesPageData(as(user))).rules.map((r) => [r.name, r.conditions.accountIds?.length ?? "any", r.elsewhere]);
    const secret = await account();
    await refused(R.saveRuleAction({ ...clinic, conditions: { ...clinic.conditions, accountIds: [secret.id] } }), /only name shared accounts/);

    // Shared when the rules were made, private since.
    const [was, ours] = [await account({ shared: [[ben, "editor"]] }), await account({ shared: [[ben, "editor"]] })];
    const { id: alone } = await ok(R.saveRuleAction({ ...clinic, name: "Alone", conditions: { ...clinic.conditions, accountIds: [was.id] } }));
    const { id: both } = await ok(R.saveRuleAction({ ...clinic, name: "Both", conditions: { ...clinic.conditions, accountIds: [was.id, ours.id] } }));
    me = ben;
    const { id: bens } = await ok(R.saveRuleAction({ ...clinic, name: "Ben's", conditions: { ...clinic.conditions, accountIds: [was.id] } }));
    me = ann;
    await ok(A.setAccountVisibilityAction({ accountId: was.id, visibility: "personal" }));
    assert.deepEqual(await seenBy(ann), [["Alone", 1, false], ["Both", 2, false], ["Ben's", 1, false]]);
    assert.deepEqual(await seenBy(ben), [["Both", 1, false], ["Ben's", 0, true]]);
    const told = JSON.stringify(await getRulesPageData(as(ben)));
    assert.ok(!told.includes(was.id) && !told.includes(alone));

    me = ben;
    await refused(R.setRuleEnabledAction({ id: alone, enabled: false }), /no longer exists/);
    // Saved as he sees them, they still run where they did: never on "any account".
    await ok(R.saveRuleAction({ ...clinic, id: both, name: "Both", conditions: { ...clinic.conditions, accountIds: [ours.id] } }));
    await ok(R.saveRuleAction({ ...clinic, id: bens, name: "Ben's" }));
    const stored = await db.select().from(s.rules).where(eq(s.rules.householdId, house.id));
    const of = (id: string) => stored.find((r) => r.id === id)!;
    assert.deepEqual([of(both).conditions.accountIds, of(both).writtenByUserId], [[was.id, ours.id], ann.id], "and saving it unchanged doesn't make it his");
    assert.deepEqual(of(bens).conditions.accountIds, [was.id]);
    // Ann may keep a filter that names what became private.
    me = ann;
    await ok(R.saveRuleAction({ ...clinic, id: alone, name: "Alone, renamed", conditions: { ...clinic.conditions, accountIds: [was.id] } }));
  });

  // ---- the other half of a transfer --------------------------------------------------------------

  scenario("the other half of a transfer counts again, in review and with nobody named, however the first half goes", async (ann) => {
    const ben = await person("Ben");
    let cents = 20_000;
    /** Money out of Ann's own account and into another one, paired by the app. Gives Ann's half once `goes` has run. */
    const halfAfter = async (into: Account, goes: (into: Account, batchId: string | null) => Promise<unknown>) => {
      cents += 100;
      me = ann;
      const mine = await account();
      await importRows([fileRow(mine, -cents)]);
      me = ben;
      let batchId: string | null = null;
      if (into.provider === "manual") ({ batchId } = await importRows([fileRow(into, cents)]));
      else await sync(into, [bank("pay", cents)]);
      const [before] = await rowsOf(mine);
      assert.deepEqual([before.isTransfer, before.needsReview, !!before.transferPairId], [true, false, true]);
      me = ben;
      await goes(into, batchId);
      me = ann;
      const [row] = await rowsOf(mine);
      const named = await db.select().from(s.transactionChanges).where(and(eq(s.transactionChanges.transactionId, row.id), eq(s.transactionChanges.userId, ben.id)));
      return [row.isTransfer, row.needsReview, row.transferPairId, named.length];
    };
    const free = [false, true, null, 0];
    const bens = (provider: "manual" | "demo") => account({ provider, owner: ben, accountClass: "credit_card", cents: -50_000, shared: [[ann, "editor"]] });
    assert.deepEqual(await halfAfter(await bens("manual"), (a) => ok(A.deleteManualAccountAction({ accountId: a.id }))), free, "its account deleted");
    assert.deepEqual(await halfAfter(await bens("demo"), (a) => ok(C.deleteConnectionAction({ connectionId: a.connectionId! }))), free, "its connection removed");
    assert.deepEqual(await halfAfter(await bens("demo"), (a) => ok(A.setInvertSignAction({ accountId: a.id, invertSign: true }))), free, "its sign turned round");
    assert.deepEqual(await halfAfter(await bens("manual"), (_, id) => ok(I.undoImportAction({ id: id! }))), free, "its import undone");
    assert.deepEqual(await halfAfter(await bens("demo"), (a) => sync(a, [], ["pay"])), free, "taken back by its bank");
    assert.deepEqual(await halfAfter(await bens("demo"), (a) => sync(a, [bank("pay", 777)])), free, "its amount changed by its bank");
    assert.deepEqual(
      await halfAfter(await bens("manual"), async (a) => ok(Tr.setTransferAction({ id: (await rowsOf(a))[0].id, isTransfer: false }))),
      free,
      "called no transfer",
    );
  });

  scenario("a transfer a person made one stays theirs when the other half goes", async () => {
    const [mine, other] = [await account(), await account()];
    await importRows([fileRow(mine, -4200)]);
    await importRows([fileRow(other, 4200)]);
    await db.update(s.transactions).set({ transferUserSet: true }).where(eq(s.transactions.accountId, mine.id));
    await ok(A.deleteManualAccountAction({ accountId: other.id }));
    const [row] = await rowsOf(mine);
    assert.deepEqual([row.isTransfer, row.needsReview, row.transferPairId], [true, false, null]);
  });

  scenario("one a rule calls a transfer stays one when the other half goes", async () => {
    const bank_ = await account({ provider: "demo" });
    await ok(R.saveRuleAction({ scope: "personal", isEnabled: true, stopProcessing: false, name: "Card payments", conditions: { payee: { op: "contains", value: "card payment" } }, actions: { setTransfer: true } }));
    const card = await account({ accountClass: "credit_card", cents: -10_000 });
    for (const cents of [5000, 3000]) await entry(card, -4, cents);
    await sync(bank_, [bank("p1", -5000, { date: day(-4), description: "CARD PAYMENT" }), bank("p2", -3000, { date: day(-4), description: "SOMETHING ELSE" })]);
    const flags = async () => (await rowsOf(bank_)).map((r) => [r.amountCents, r.isTransfer, r.needsReview, !!r.transferPairId]);
    assert.deepEqual(await flags(), [[-5000, true, false, true], [-3000, true, false, true]]);
    await ok(A.deleteManualAccountAction({ accountId: card.id }));
    assert.deepEqual(await flags(), [[-5000, true, false, false], [-3000, false, true, false]]);
  });

  scenario("two people file the same new shops at once, in another order", async (ann) => {
    const ben = await person("Ben");
    const a = await account({ provider: "demo", shared: [[ben, "editor"]] });
    const [g] = await db.insert(s.categoryGroups).values({ householdId: house.id, name: "Group", kind: "variable" }).returning();
    const [c] = await db.insert(s.categories).values({ householdId: house.id, groupId: g.id, name: "Shops" }).returning();
    for (let round = 0; round < 4; round++) {
      const shops = Array.from({ length: 30 }, (_, i) => i);
      const rows = async (order: number[]) =>
        (await db.insert(s.transactions).values(order.map((k, i) => ({
          id: `${String(i).padStart(8, "0")}${randomUUID().slice(8)}`, householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(-3), amountCents: -100 - k,
          rawDescription: `Shop ${k}`, payee: `Shop ${k}`, merchantKey: `shop ${"abcdefghij"[round]}${"abcdefghijklmnopqrstuvwxyzäöüß"[k]}`, status: "posted" as const,
        }))).returning({ id: s.transactions.id })).map((r) => r.id);
      const [one, two] = [await rows(shops), await rows([...shops].reverse())];
      me = ann;
      const first = Tr.bulkCategorizeAction({ ids: one, categoryId: c.id });
      me = ben;
      await Promise.all([ok(first), ok(Tr.bulkCategorizeAction({ ids: two, categoryId: c.id }))]);
    }
    const learned = await db.select().from(s.merchantMemory).where(eq(s.merchantMemory.householdId, house.id));
    assert.deepEqual([learned.length, new Set(learned.map((m) => m.confidence))], [120, new Set([2])]);
  });

  scenario("an alert that found its purchase in a statement is recorded itself once the statement is undone", async (ann) => {
    const Ing = load("@/lib/email/ingest") as typeof import("@/lib/email/ingest");
    const E = load("@/lib/actions/email") as typeof import("@/lib/actions/email");
    const card = await account({ cents: 0, accountClass: "credit_card" });
    await db.insert(s.emailLinks).values({ userId: ann.id, householdId: house.id, host: "mail.example.test", port: 993, username: "me", encryptedPassword: "x" });
    const [year, month, date] = day(-5).split("-");
    const bought = (cents: number) =>
      ["Authentication-Results: mx.example.net; dmarc=pass header.from=servicing.synchrony.com", "From: alerts@servicing.synchrony.com", "To: me@example.test", "Subject: A purchase was made with your Example Card",
        `Date: ${new Date(`${day(-5)}T15:00:00Z`).toUTCString()}`, `Message-ID: <${randomUUID()}@t>`, "Content-Type: text/plain", "",
        `Account ending in 1234\r\nA purchase of $${(cents / 100).toFixed(2)} was made at Cedar Shop on ${month}/${date}/${year}.`].join("\r\n");
    let uid = 0;
    const arrives = (mail: string) =>
      Ing.checkEmailInbox(ann.id, { source: { verify: async () => {}, fetchNew: async (c) => ({ uidValidity: c.uidValidity ?? "1", lastUid: ++uid, more: false, messages: [{ uid, raw: Buffer.from(mail), receivedAt: new Date(), missing: false }] }) } });
    await arrives(bought(100));
    const [known] = await db.select().from(s.emailCards).where(eq(s.emailCards.userId, ann.id));
    await ok(E.assignEmailCardAction({ cardId: known.id, accountId: card.id }));

    const { batchId } = await importRows([fileRow(card, -2500)]);
    await arrives(bought(2500));
    const listed = async () => (await rowsOf(card)).map((r) => [r.amountCents, r.externalId.split(":")[0]]);
    assert.deepEqual(await listed(), [[-2500, "csv"], [-100, "email"]]);
    assert.deepEqual(await ok(I.undoImportAction({ id: batchId })), { removed: 1, restored: 1 });
    assert.deepEqual(await listed(), [[-2500, "email"], [-100, "email"]]);
    assert.equal((await balancesOf(card)).current, -2600);

    // A balance typed on the purchase's own day, after its alert came, counted it: the alert given back isn't taken off again.
    const other = await account({ cents: 0, accountClass: "credit_card" });
    await ok(E.assignEmailCardAction({ cardId: known.id, accountId: other.id }));
    const file = await importRows([fileRow(other, -3300)]);
    await arrives(bought(3300));
    await type_(other, -5, -8000);
    await ok(I.undoImportAction({ id: file.batchId }));
    assert.deepEqual([(await rowsOf(other)).map((r) => r.amountCents), (await balancesOf(other)).current], [[-3300], -8000]);

    // Typed first, found by its alert, then deleted: the alert's own takes its place.
    const typed = { accountId: other.id, date: day(-5), amount: "44.00", direction: "out" as const, payee: "Cedar", categoryId: null, notes: null };
    const { id } = await ok(M.addTransactionAction({ ...typed, entryId: randomUUID() }));
    await arrives(bought(4400));
    const now = (await balancesOf(other)).current;
    assert.equal((await ok(M.deleteManualTransactionAction({ id }))).alerts, 1);
    assert.deepEqual((await rowsOf(other)).map((r) => [r.amountCents, r.externalId.split(":")[0]]), [[-4400, "email"], [-3300, "email"]]);
    assert.equal((await balancesOf(other)).current, now);
    const again = (await rowsOf(other)).find((r) => r.amountCents === -4400)!;
    assert.equal((await ok(M.deleteManualTransactionAction({ id: again.id }))).alerts, 0, "deleting the alert's own row is the end of it");
    assert.deepEqual((await rowsOf(other)).map((r) => r.amountCents), [-3300]);
  });

  // ---- Undo of an import on an account kept by hand ----------------------------------------------

  scenario("Undo of a statement gives back every balance, the copies made while it stood included, in any order", async () => {
    const a = await account({ cents: 0 });
    await type_(a, -30, 10_000);
    await nights(-29, -20);
    const start = await balancesOf(a);
    // It closes on the very balance the account had: nothing changes then, but the balance typed before decides again after Undo.
    const first = await statement(a, [-26, 10_000], [-22, 10_000]);
    const second = await statement(a, [-22, 10_000], [-20, 7_000]);
    await nights(-19, -15);
    assert.deepEqual([(await balancesOf(a)).current, (await balancesOf(a))["-15"]], [7_000, "7000 cron"]);
    await undo(first);
    const one = await balancesOf(a);
    assert.deepEqual([one["-26"], one["-22"], one["-20"], one["-15"], one.current], ["10000 cron", "10000 statement", "7000 statement", "7000 cron", 7_000], "the later one's opening balance stands now");
    await undo(second);
    assert.deepEqual(await balancesOf(a), { ...start, "-19": "10000 cron", "-18": "10000 cron", "-17": "10000 cron", "-16": "10000 cron", "-15": "10000 cron" });
  });

  scenario("a purchase entered while a statement stood counts once the statement is undone, and deleting it adds nothing", async () => {
    const a = await account({ cents: 0 });
    await type_(a, -30, 10_000);
    await nights(-29, -20);
    const id = await statement(a, null, [-20, 9_000]);
    const bought = await entry(a, -25, -400);
    assert.equal((await balancesOf(a)).current, 9_000, "the statement counts it already");
    await undo(id);
    const after = await balancesOf(a);
    assert.deepEqual([after["-26"], after["-25"], after["-20"], after.current], ["10000 cron", "9600 cron", "9600 cron", 9_600]);
    await ok(M.deleteManualTransactionAction({ id: bought.id }));
    assert.equal((await balancesOf(a)).current, 10_000);
  });

  scenario("Undo of a balance file gives a typed balance back as typed when it was, and never an undone statement's", async () => {
    const a = await account({ cents: 0 });
    await type_(a, -20, 10_000);
    const bought = await entry(a, -20, -400);
    const typed = await balancesOf(a);
    await undo(await balanceFile(a, [-20, 5_000]));
    assert.deepEqual(await balancesOf(a), typed);
    await ok(M.deleteManualTransactionAction({ id: bought.id }));
    assert.deepEqual(await balancesOf(a), { current: 10_000, "-20": "10000 manual" }, "typed before the purchase, so both move");

    // A synced account's too: there a statement only fills days without a balance.
    for (const provider of ["manual", "demo"] as const) {
      const b = await account({ provider, cents: 10_000 });
      const pdf = await statement(b, null, [-20, 9_000]);
      const file = await balanceFile(b, [-20, 5_000]);
      await undo(pdf);
      assert.equal((await balancesOf(b))["-20"], "5000 import");
      await undo(file);
      assert.deepEqual(await balancesOf(b), { current: 10_000 });
    }
  });

  scenario("a day two imports have the same balance for stays while one of them stands", async () => {
    for (const provider of ["manual", "demo"] as const) {
      const a = await account({ provider, cents: 10_000 });
      const winter = await balanceFile(a, [-30, 5_000], [-20, 6_000]);
      const year = await balanceFile(a, [-30, 5_000], [-20, 6_000], [-10, 7_000]);
      await undo(winter);
      const days = async () => Object.fromEntries(Object.entries(await balancesOf(a)).filter(([d]) => d !== "current"));
      assert.deepEqual(await days(), { "-30": "5000 import", "-20": "6000 import", "-10": "7000 import" }, provider);
      const pdf = await statement(a, [-10, 7_000], [-5, 9_000]);
      await undo(year);
      assert.deepEqual(await days(), { "-10": "7000 statement", "-5": "9000 statement" }, provider);
      const file = await balanceFile(a, [-10, 7_000], [-5, 8_000]);
      await undo(pdf);
      assert.deepEqual(await days(), { "-10": "7000 import", "-5": "8000 import" }, provider);
      await undo(file);
      assert.deepEqual(await balancesOf(a), { current: 10_000 }, provider);
    }
  });

  scenario("an import made by an older version is undone as well as what it kept allows", async () => {
    const a = await account({ cents: 0 });
    await type_(a, -30, 10_000);
    await nights(-29, -20);
    const start = await balancesOf(a);
    const id = await statement(a, [-28, 12_000], [-24, 9_000]);
    const was = Object.fromEntries(Object.entries(await balancesOf(a)).flatMap(([d, v]) => (v === start[d] || String(v).endsWith("statement") ? [] : [[d === "current" ? d : day(Number(d)), [10_000, Number.parseInt(String(v))]]])));
    const copies = [-28, -24].map((n) => ({ date: day(n), cents: 10_000, source: "cron" }));
    const stored = { opening: { date: day(-28), cents: 12_000 }, closing: { date: day(-24), cents: 9_000 } };
    await db.update(s.importBatches).set({ details: { closing: day(-24), statement: { accountId: a.id, dates: [day(-28), day(-24)], ...stored, copies, moved: was } } }).where(eq(s.importBatches.id, id));
    await nights(-19, -18);
    await undo(id);
    assert.deepEqual(await balancesOf(a), { ...start, "-19": "10000 cron", "-18": "10000 cron" });
  });

  scenario("a file's row a merged feed shared with another one is still that import's to undo", async () => {
    const kept = await account({ provider: "demo" });
    const pair = async () => {
      const feed = await account({ provider: "demo" });
      await sync(kept, [bank("live", -1000)]);
      const { batchId } = await importRows([fileRow(feed, -1000)]);
      await merge(kept, feed);
      assert.equal((await rowsOf(kept)).length, 1);
      return { feed, batchId };
    };
    const one = await pair();
    await ok(A.unmergeAccountAction({ accountId: one.feed.id }));
    assert.deepEqual((await rowsOf(one.feed)).map((r) => r.importBatchId), [one.batchId]);
    assert.equal((await ok(I.undoImportAction({ id: one.batchId }))).removed, 1);
    assert.deepEqual([(await rowsOf(one.feed)).length, (await rowsOf(kept)).length], [0, 1]);

    // Undone once the feed is the account shown: the other feed's row stays, and unmerging later doesn't bring the file's back.
    const two = await pair();
    await ok(A.makePrimaryAccountAction({ accountId: two.feed.id }));
    await undo(two.batchId);
    assert.equal((await rowsOf(two.feed)).length, 1);
    await ok(A.makePrimaryAccountAction({ accountId: kept.id }));
    await ok(A.unmergeAccountAction({ accountId: two.feed.id }));
    assert.deepEqual([(await rowsOf(two.feed)).length, (await rowsOf(kept)).length], [0, 1]);
  });

  scenario("merging leaves the balance a file or statement gave for today, and only moves the current one", async () => {
    const [kept, feed] = [await account({ provider: "demo", cents: 10_000 }), await account({ provider: "demo", cents: 12_000 })];
    await db.update(s.accounts).set({ balanceUpdatedAt: new Date() }).where(eq(s.accounts.id, feed.id));
    await balanceFile(kept, [0, 11_000]);
    await merge(kept, feed);
    assert.deepEqual(await balancesOf(kept), { current: 12_000, "0": "11000 import" });
    await ok(A.makePrimaryAccountAction({ accountId: feed.id }));
    assert.deepEqual(await balancesOf(feed), { current: 12_000, "0": "11000 import" });
  });

  // ---- alerts that come or go between a file's preview and its import -----------------------------

  scenario("an alert that came after the preview is confirmed, and one deleted since has its row added", async () => {
    const card = await account({ cents: 0 });
    /** As recorded from a bank's email. */
    const alert = async (cents: number) =>
      (await db.insert(s.transactions).values({ householdId: house.id, accountId: card.id, externalId: `email:${randomUUID()}`, date: day(-5), amountCents: cents, rawDescription: "CEDAR", payee: "Cedar", status: "posted", rawPayload: { source: "email", movesBalance: true } }).returning())[0];
    const preview = (rows: ImportTxRow[]) => ok(I.previewTransactionsImportAction({ rows }));
    const listed = async () => (await rowsOf(card)).map((r) => [r.amountCents, r.externalId.split(":")[0], r.status]);

    const late = fileRow(card, -1000);
    const before = await preview([late]);
    await alert(-1000);
    const done = await importRows([late], { known: before.known });
    assert.deepEqual([done.imported, done.confirmed, await listed()], [0, 1, [[-1000, "email", "reconciled"]]]);
    await undo(done.batchId);
    assert.deepEqual(await listed(), [[-1000, "email", "posted"]]);

    // Ticked although the preview showed it beside the alert: a second purchase, and it stays one.
    const twice = await preview([late]);
    assert.ok(twice.matches[0]?.alertId);
    assert.equal((await importRows([late], { known: twice.known })).imported, 1);

    const [gone, other] = [await alert(-700), fileRow(card, -600)];
    const row = fileRow(card, -700);
    const shown = await preview([row, other]);
    assert.equal(shown.matches[0]?.alertId, gone.id);
    await ok(M.deleteManualTransactionAction({ id: gone.id }));
    const r = await importRows([other], { confirm: [{ id: gone.id, row }], known: shown.known, totalRows: 2 });
    assert.deepEqual([r.imported, r.confirmed], [2, 0]);
    assert.deepEqual((await listed()).map(([c]) => c), [-1000, -1000, -700, -600]);
  });

  // Two accounts live through the same days; one also gets imports that are undone sooner or later. After that nobody can tell them apart.
  const SEEDS = (process.env.DM_TEST_SEEDS ?? "1-8").split("-").map(Number);
  for (let seed = SEEDS[0]; seed <= SEEDS[1]; seed++) {
    scenario(`an undone import leaves no trace in any balance (${seed})`, async () => {
      let state = seed * 7919;
      const random = (n: number) => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      const { sql } = load("drizzle-orm") as typeof import("drizzle-orm");
      const { flipBalances } = load("@/lib/finance/polarity") as typeof import("@/lib/finance/polarity");
      const both = [await account({ cents: 10_000 }), await account({ cents: 10_000 })];
      const [undone] = both;
      let unique = 0;
      const amount = () => 100 * (1 + random(40)) + ++unique % 100;
      const log: string[] = [];
      // Half of them start with days whose balance nothing on record explains.
      if (random(2)) {
        for (const a of both) await db.insert(s.accountBalanceSnapshots).values(Array.from({ length: 6 }, (_, i) => ({ accountId: a.id, snapshotDate: day(-46 + i), balanceCents: 5_000 + 137 * i, source: "seed" })));
        log.push("seeded");
      }
      const entries: { ids: string[]; n: number }[] = [];
      const open: { id: string; kind: "statement" | "file" }[] = [];
      let last = -47;
      /** Nights an import's own balance was there already: no copy then, and none to give back (the day is worked out from the next). */
      const missed = new Set<string>();
      const compare = async (when: string) => {
        const [x, y] = [await balancesOf(both[0]), await balancesOf(both[1])];
        for (const d of missed) if (!(d in x)) delete y[d];
        assert.deepEqual(x, y, `${when}: ${log.join(", ")}`);
      };
      /** One import, on both or only on the one it is undone on. */
      const importOn = async (accounts: Account[], n: number) => {
        const from = Math.max(n - 1 - random(10), -47);
        // Now and then the very balance the day has.
        const held = await balancesOf(undone);
        const balance = (d: number) => (String(d) in held && !random(3) ? Number.parseInt(String(held[d])) : amount() * 3);
        const [open_, close] = [balance(from), balance(n)];
        const [cents, d] = [amount(), from + 1 + random(n - from)];
        const kind = random(3) ? "statement" : "file";
        const later = random(2) || from === n ? null : [n, close] as [number, number];
        if (kind === "file" && (later ? [from, n] : [from]).every((d) => Number.parseInt(String(held[d])) === (d === from ? open_ : close))) return null;
        const opens = random(4) > 0 && from !== n;
        const ids: string[] = [];
        for (const a of accounts) {
          if (kind === "file") ids.push(await balanceFile(a, [from, open_], ...(later ? [later] : [])));
          else ids.push(await statement(a, opens ? [from, open_] : null, [n, close], [fileRow(a, -cents, d, `Row ${unique}`)]));
        }
        log.push(`${kind} ${from}:${open_} ${n}:${kind === "file" ? (later?.[1] ?? "") : close} row ${d}:${-cents}${accounts.length > 1 ? "" : " (undone later)"}`);
        return { id: ids[0], kind: kind as "statement" | "file" };
      };
      const undoOne = async (i: number) => {
        const r = await I.undoImportAction({ id: open[i].id });
        if (!r.ok) {
          assert.match(r.error, /A balance changed since/);
          log.push(`undo of ${open[i].kind} refused`);
          return false;
        }
        log.push(`undo ${open[i].kind} ${i}`);
        open.splice(i, 1);
        if (!open.length) await compare("once undone");
        return true;
      };
      for (let n = -40; n <= -1; n++) {
        const what = random(17);
        const back = Math.max(n - random(12), -46);
        if (what < 4) {
          const cents = random(3) ? -amount() : amount();
          const ids: string[] = [];
          for (const a of both) ids.push((await entry(a, back, cents)).id);
          entries.push({ ids, n: back });
          log.push(`entry ${back}:${cents}`);
        } else if (what === 4) {
          const cents = amount() * 3;
          for (const a of both) await type_(a, n, cents);
          log.push(`typed ${n}:${cents}`);
        } else if (what === 5 && entries.length) {
          const [e] = entries.splice(random(entries.length), 1);
          for (const id of e.ids) await ok(M.deleteManualTransactionAction({ id }));
          log.push(`deleted entry ${e.n}`);
        } else if (what === 6 && entries.length) {
          const e = entries[random(entries.length)];
          const cents = amount();
          for (const [i, id] of e.ids.entries()) await ok(M.updateManualTransactionAction({ id, accountId: both[i].id, date: day(back), amount: (cents / 100).toFixed(2), direction: "out", payee: "Test", categoryId: null, notes: null }));
          log.push(`entry ${e.n} is ${back}:${-cents}`);
          e.n = back;
        } else if (what === 7) {
          const cents = amount() * 3;
          // An email for a day an import has a balance on already is left out for good, so that import's Undo can't bring it.
          if (/statement|import/.test(String((await balancesOf(undone))[back]))) continue;
          for (const a of both) await emailed(a, back, cents);
          log.push(`emailed ${back}:${cents}`);
        } else if (what === 8 && !open.length) {
          for (const a of both) await db.update(s.accounts).set({ currentBalanceCents: sql`current_balance_cents + 11` }).where(eq(s.accounts.id, a.id));
          log.push("+11 unexplained");
        } else if (what === 16 && !random(2)) {
          // Its type changed between owned and owed.
          await db.transaction(async (tx) => { for (const a of both) await flipBalances(tx, a.id); });
          log.push("turned");
        } else if (what < 12) {
          const made = await importOn([undone], back);
          if (made) open.push(made);
        }
        else if (what === 12 && !open.length) await importOn(both, back);
        else if (what === 13 && open.length) await undoOne(random(open.length));
        if (random(8)) {
          if (String(n) in (await balancesOf(undone))) missed.add(String(n));
          await night(n);
          last = n;
        }
      }
      while (open.length && (await undoOne(open.length - 1)));
      assert.equal(open.length, 0, log.join(", "));
      await compare(`at the end (last night ${last})`);
    });
  }

  // ---- a row that two feeds report, and a pending one that posts ----------------------------------

  const unmerge = (feed: Account) => ok(A.unmergeAccountAction({ accountId: feed.id }));
  /** The bank's id, amount, status and note of each row. */
  const seen = async (a: Account) => (await rowsOf(a)).map((r) => [r.externalId.replace(/^merge:[^:]+:/, "merge:"), r.amountCents, r.status, r.notes]);
  const posts = (externalId: string, amountCents: number, replaces: string, more: Partial<NormalizedTransaction> = {}) => bank(externalId, amountCents, { replacesExternalId: replaces, ...more });

  scenario("a pending charge that posts under a new id stays the same row, with all that hangs on it", async (ann) => {
    const a = await account({ provider: "demo" });
    await sync(a, [bank("hold", -1000, { pending: true })]);
    const [pending] = await rowsOf(a);
    await ok(Tr.updateTransactionAction({ id: pending.id, notes: "Lunch", tags: ["work"] }));
    await ok(Tr.saveSplitsAction({ id: pending.id, parts: [-400, -600].map((amountCents) => ({ amountCents, categoryId: null })) }));
    await db.insert(s.transactionReceipts).values({ householdId: house.id, transactionId: pending.id, uploadedByUserId: ann.id, fileName: "test.pdf", contentType: "application/pdf", sizeBytes: 7, sha256: "0".repeat(64) });
    await db.insert(s.expectedRefunds).values({ householdId: house.id, transactionId: pending.id, createdByUserId: ann.id, amountCents: 300, expectedBy: day(20) });
    // A tip was added; and a second charge names the same pending one: it is a charge of its own.
    await sync(a, [posts("final", -1200, "hold", { date: day(-4) }), posts("second", -700, "hold", { date: day(-3) })], ["hold"]);
    assert.deepEqual(await seen(a), [["final", -1200, "posted", "Lunch"], ["second", -700, "posted", null]]);
    const [now, second] = await rowsOf(a);
    assert.deepEqual([now.id, now.tags, now.isSplit, now.needsReview, second.isSplit], [pending.id, ["work"], true, true, false]);
    const on = async (t: typeof s.transactionReceipts | typeof s.expectedRefunds) => (await db.select().from(t).where(eq(t.transactionId, now.id))).length;
    assert.deepEqual([await on(s.transactionReceipts), await on(s.expectedRefunds)], [1, 1]);
    const parts = await db.select().from(s.transactionSplits).where(eq(s.transactionSplits.transactionId, now.id)).orderBy(s.transactionSplits.sortOrder);
    assert.deepEqual(parts.map((p) => p.amountCents), [-480, -720]);
    // The next sync says the same again: nothing changes.
    await sync(a, [bank("final", -1200, { date: day(-4) }), bank("second", -700, { date: day(-3) })]);
    assert.equal((await rowsOf(a)).length, 2);
  });

  scenario("a shared charge that posts, or is taken back, stays with the other feed", async () => {
    const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    await sync(a, [bank("hold", -1000, { pending: true }), bank("kept", -2000, { date: day(-20) }), bank("own", -50)]);
    await sync(b, [bank("b1", -1000), bank("b2", -2000, { date: day(-19), description: "Orchid Bakery" }), bank("b3", -3000, { date: day(-12) })]);
    await sync(a, [posts("final", -1000, "hold")], ["hold"]);
    // Merged: two are shared. The second only by its amount, days apart, once the names are known to be one shop: so not here.
    assert.equal((await merge(a, b)).matched, 1);
    // The kept account's bank takes its rows back: what the other bank has as well becomes that one's.
    const [row] = (await rowsOf(a)).filter((r) => r.externalId === "final");
    await ok(Tr.updateTransactionAction({ id: row.id, notes: "Lunch" }));
    await sync(a, [], ["final", "own"]);
    assert.deepEqual((await seen(a)).sort(), [["kept", -2000, "posted", null], ["merge:b1", -1000, "posted", "Lunch"], ["merge:b2", -2000, "posted", null], ["merge:b3", -3000, "posted", null]]);
    // It is the feed's own now: another sync adds nothing, a new amount is followed, unmerging gives it back.
    await sync(b, [bank("b1", -1100)]);
    assert.deepEqual((await rowsOf(a)).filter((r) => r.externalId.endsWith(":b1")).map((r) => [r.id, r.amountCents]), [[row.id, -1100]]);
    await unmerge(b);
    assert.deepEqual([await seen(a), await seen(b)], [[["kept", -2000, "posted", null]], [["b2", -2000, "posted", null], ["b3", -3000, "posted", null], ["b1", -1100, "posted", "Lunch"]]]);
  });

  scenario("a merged feed takes a charge back that the kept account's bank has too, then that one does", async () => {
    const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    await merge(a, b);
    await sync(b, [bank("b1", -1000, { date: day(-6), description: "CEDAR SHOP 12" })]);
    await sync(a, [bank("a1", -1000)]);
    assert.deepEqual(await seen(a), [["merge:b1", -1000, "posted", null]]);
    await sync(b, [], ["b1"]);
    const [row] = await rowsOf(a);
    assert.deepEqual([row.externalId, row.date, row.rawDescription], ["a1", day(-5), "Cedar Shop"]);
    await sync(a, [bank("a1", -1000)]);
    assert.equal((await rowsOf(a)).length, 1);
    await sync(a, [], ["a1"]);
    assert.deepEqual(await rowsOf(a), []);
  });

  scenario("a late pending report never takes back what another feed has as posted", async () => {
    const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    const hold = bank("hold", -1000, { pending: true });
    await sync(a, [hold]);
    await sync(b, [bank("b1", -1000)]);
    assert.equal((await merge(a, b)).matched, 1);
    await sync(a, [hold]);
    assert.deepEqual(await seen(a), [["merge:b1", -1000, "posted", null]], "the row of the one that posted it");
    // Its own feed alone may: nobody else has it as posted.
    const c = await account({ provider: "demo" });
    await sync(c, [bank("x", -1000)]);
    await sync(c, [bank("x", -1000, { pending: true })]);
    assert.deepEqual(await seen(c), [["x", -1000, "pending", null]]);
  });

  scenario("two shops with one price are one only once they stood like that at two amounts", async () => {
    const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    await merge(a, b);
    const books = (id: string, cents: number, d: number) => bank(id, cents, { date: day(d), description: "EXAMPLE BOOKS" });
    const oil = (id: string, cents: number, d: number) => bank(id, cents, { date: day(d), description: "SHELL OIL" });
    await sync(a, [books("a1", -3000, -40)]);
    await sync(b, [oil("b1", -3000, -39)]);
    await sync(a, [books("a2", -1850, -20)]);
    await sync(b, [oil("b2", -1850, -18)]);
    assert.equal((await rowsOf(a)).length, 4, "once before says nothing");
    await sync(a, [books("a3", -3000, -10)]);
    await sync(b, [oil("b3", -3000, -9)]);
    assert.equal((await rowsOf(a)).length, 5, "twice at different amounts: two names of one shop");
  });

  scenario("undoing an import, or deleting an entry, leaves what a bank feed has as well", async () => {
    const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    const batch = await importRows([fileRow(a, -1000), fileRow(a, -2500, -4, "Only In File")]);
    const typed = await entry(a, -8, -4200);
    await sync(b, [bank("b1", -1000, { date: day(-6) }), bank("b2", -4200, { date: day(-8), description: "TEST" })]);
    assert.equal((await merge(a, b)).matched, 2);
    assert.equal((await undo(batch.batchId)).removed, 1);
    assert.deepEqual((await seen(a)).map((r) => r.slice(0, 2)).sort(), [["merge:b1", -1000], [`manual:${(await rowsOf(a)).find((r) => r.id === typed.id)!.externalId.slice(7)}`, -4200]].sort());
    assert.equal((await ok(M.deleteManualTransactionAction({ id: typed.id }))).banks, true);
    assert.deepEqual((await rowsOf(a)).map((r) => [r.externalId.split(":")[2], r.date, r.amountCents, r.importBatchId]), [["b2", day(-8), -4200, null], ["b1", day(-6), -1000, null]]);
    const alone = await entry(a, -2, -100);
    assert.equal((await ok(M.deleteManualTransactionAction({ id: alone.id }))).banks, false);
    assert.equal((await rowsOf(a)).length, 2);
  });

  scenario("a change saved while a sync replaces the row is never lost, nor reported saved on a row that is gone", async () => {
    const { sql } = load("drizzle-orm") as typeof import("drizzle-orm");
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** A database transaction that did this and waits to be told to finish. */
    const holding = async (what: (tx: import("@/lib/db").Tx) => Promise<unknown>) => {
      let release = () => {};
      const free = new Promise<void>((r) => (release = r));
      let begun = () => {};
      const ready = new Promise<void>((r) => (begun = r));
      const done = db.transaction(async (tx) => {
        await what(tx);
        begun();
        await free;
      });
      await ready;
      return async () => {
        release();
        await done;
      };
    };
    const a = await account({ provider: "demo" });
    await sync(a, [bank("hold", -1000, { pending: true }), bank("hold2", -2000, { pending: true })]);
    const [two, one] = await rowsOf(a);

    // Saved just before: the sync waits for it, then sees it.
    let finish = await holding((tx) => tx.update(s.transactions).set({ isExcluded: true, userModifiedAt: new Date(), userModifiedBy: me.id }).where(eq(s.transactions.id, one.id)));
    const first = sync(a, [posts("final", -1000, "hold")], ["hold"]);
    await pause(400);
    await finish();
    await first;
    assert.deepEqual((await rowsOf(a)).find((r) => r.id === one.id)?.externalId, "final");
    assert.equal((await rowsOf(a)).find((r) => r.id === one.id)?.isExcluded, true);

    // Pressed while the sync is at it (held up at its last step): it waits, and lands on the posted row.
    finish = await holding((tx) => tx.execute(sql`select 1 from connections where id = ${a.connectionId}::uuid for share`));
    const again = sync(a, [posts("final2", -2000, "hold2")], ["hold2"]);
    await pause(600);
    const pressed = Tr.setExcludedAction({ ids: [two.id], isExcluded: true });
    await pause(400);
    await finish();
    await again;
    assert.equal((await ok(pressed)).updated, 1);
    const now = (await rowsOf(a)).find((r) => r.id === two.id);
    assert.deepEqual([now?.externalId, now?.isExcluded], ["final2", true]);

    // A row that goes away first: refused, not "1 changed".
    finish = await holding((tx) => tx.delete(s.transactions).where(eq(s.transactions.id, two.id)));
    const late = Tr.setExcludedAction({ ids: [two.id], isExcluded: false });
    await pause(400);
    await finish();
    await refused(late, /no longer here/);
  });

  scenario("the forecast and paystubs never take one currency for another", async (ann) => {
    const { getForecast, getLowBalanceAhead } = load("@/lib/data/forecast") as typeof import("@/lib/data/forecast");
    const { getPaystubsPageData } = load("@/lib/data/paystubs") as typeof import("@/lib/data/paystubs");
    const [dollars, euros] = [await account({ cents: 200_000 }), await account({ cents: 60_000, currency: "EUR" })];
    await db.update(s.accounts).set({ mask: "4321" }).where(eq(s.accounts.id, euros.id));
    await db.insert(s.transactions).values([
      ...[-4, -9, -13].map((n) => ({ householdId: house.id, accountId: euros.id, externalId: randomUUID(), date: day(n), amountCents: -1100 + n, currency: "EUR", rawDescription: `Cafe ${-n}`, payee: `Cafe ${-n}` })),
      { householdId: house.id, accountId: euros.id, externalId: "pay", date: day(-1), amountCents: 250_000, currency: "EUR", rawDescription: "Test pay", payee: "Test pay" },
    ]);
    await db.insert(s.recurringSeries).values({ householdId: house.id, ownerUserId: ann.id, scope: "personal", name: "Rent", payee: "Rent", merchantKey: "rent", amountCents: -40_000, frequency: "monthly", anchorDate: day(3) });
    await db.insert(s.paystubs).values([-43, -29, -15, -1].map((n) => ({ householdId: house.id, ownerUserId: ann.id, source: "manual" as const, employer: "Test Works", payDate: day(n), grossCents: 300_000, netCents: 250_000, addsUp: true, depositSplit: [{ last4: "4321", cents: 250_000 }] })));

    const f = await getForecast(as(ann), "all", day(0), 30, { everyday: false, deposits: false, thresholdCents: 90_000 });
    const of = (a: Account) => f.accounts.find((x) => x.id === a.id)!;
    assert.deepEqual(of(euros).projection.items.map((i) => i.label), [], "no dollar bill and no dollar pay in the euro account");
    assert.ok(of(dollars).projection.items.some((i) => i.label === "Rent" && i.amountCents === -40_000));
    assert.deepEqual([of(euros).status, of(euros).alertCents, of(dollars).alertCents], ["ok", 0, 90_000]);
    assert.deepEqual((await getLowBalanceAhead(as(ann), "all", day(0), 90_000, 14)).map((x) => x.accountId), []);
    const page = await getPaystubsPageData(as(ann), { year: Number(day(-1).slice(0, 4)), defaultYear: Number(day(-1).slice(0, 4)), today: day(0) });
    assert.deepEqual(page.employers.flatMap((e) => e.stubs.flatMap((x) => x.deposits.map((d) => d.match))).filter(Boolean), []);
  });

  // ---- what an admin hears of the others' things -------------------------------------------------

  scenario("the System page says nothing of how much the others have", async (ann) => {
    const { getReceiptsUsage } = load("@/lib/data/system") as typeof import("@/lib/data/system");
    const { jobStatusFor } = load("@/lib/cron/scheduler") as typeof import("@/lib/cron/scheduler");
    const ben = await person("Ben", "admin");
    const a = await account();
    await importRows([fileRow(a, -900)]);
    const [row] = await rowsOf(a);
    await db.insert(s.transactionReceipts).values({ householdId: house.id, transactionId: row.id, uploadedByUserId: ann.id, fileName: "test.pdf", contentType: "application/pdf", sizeBytes: 77_777, sha256: "0".repeat(64) });
    const used = async (user: SessionUser) => (({ count, bytes }) => [count, bytes])(await getReceiptsUsage(as(user)));
    assert.deepEqual([await used(ann), await used(ben)], [[1, 77_777], [0, 0]]);
    const status = { lastStartedAt: "", lastFinishedAt: null, durationMs: 5, ok: true, summary: "1 inbox(es), 1 failed", error: null };
    assert.deepEqual([jobStatusFor(false, status).summary, jobStatusFor(true, status).summary], [null, status.summary]);
  });

  // ---- what else one member could learn of another, or do to them -----------------------------------

  /** Rows as a bank gave them, put there without anything matching or categorizing them. */
  const put = (a: Account, ...rows: [number, number, string?][]) =>
    db.insert(s.transactions).values(rows.map(([cents, d, name = "Cedar Shop"]) => ({
      householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(d), amountCents: cents, currency: a.currency, rawDescription: name, payee: name, merchantKey: name.toLowerCase(),
    }))).returning();

  scenario("matching transfers tells nobody of pairs they can't see, and Match now leaves the others' accounts alone", async (ann) => {
    const { matchTransfersNowAction, updateTransferSettingsAction } = load("@/lib/actions/transfers") as typeof import("@/lib/actions/transfers");
    const ben = await person("Ben", "admin");
    const [checking, savings] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    await put(checking, [-75_000, -6]);
    await put(savings, [75_000, -5]);
    const paired = async () => (await rowsOf(checking)).map((r) => r.isTransfer);

    me = ben;
    const own = [await account(), await account()];
    assert.equal((await importRows([fileRow(own[0], -1234, -9)])).transfers, 0, "an import counts its own accounts' pairs");
    assert.deepEqual(await paired(), [false], "and matches nothing between accounts it didn't touch");
    assert.equal((await importRows([fileRow(own[0], -900, -4), fileRow(own[1], 900, -4)])).transfers, 1);

    await db.update(s.households).set({ transferAutoMatch: false }).where(eq(s.households.id, house.id));
    assert.deepEqual(await ok(matchTransfersNowAction()), { matched: 0 });
    assert.deepEqual(await paired(), [false], "an admin's Match now is for the admin's accounts");
    // Switched on it is the household's rule, for everyone's accounts: still nobody else's to count.
    await put(own[0], [-4400, -4]);
    await put(own[1], [4400, -4]);
    assert.deepEqual(await ok(updateTransferSettingsAction({ autoMatch: true, windowDays: 3, suggestDays: 10, aiAuto: false })), { matched: 1 });
    assert.deepEqual(await paired(), [true]);
    me = ann;
    await put(checking, [-800, -4]);
    await put(savings, [800, -4]);
    assert.deepEqual(await ok(matchTransfersNowAction()), { matched: 1 });
  });

  scenario("a deactivated member's phone hears nothing more, and their private bank feeds rest", async (ann) => {
    const { setMemberActiveAction } = load("@/lib/actions/household") as typeof import("@/lib/actions/household");
    const { flushHeldPushes } = load("@/lib/notify/engine") as typeof import("@/lib/notify/engine");
    const push = load("@/lib/notify/push") as typeof import("@/lib/notify/push");
    const { runScheduledSyncs } = load("@/lib/providers/sync-engine") as typeof import("@/lib/providers/sync-engine");
    const ben = await person("Ben");
    const own = await account({ provider: "demo", owner: ben });
    const ours = await account({ provider: "demo", owner: ben, shared: [[ann, "viewer"]] });
    // One bank link with a private account that is merged into a shared one.
    const behind = await account({ provider: "demo", owner: ben });
    await db.update(s.accounts).set({ mergedIntoId: ours.id }).where(eq(s.accounts.id, behind.id));
    const held = () => db.insert(s.notifications).values({ householdId: house.id, userId: ben.id, type: "budget_warning", title: "Groceries at 90%", body: "Test", pushPending: true });
    const pending = async () => (await db.select().from(s.notifications).where(eq(s.notifications.userId, ben.id))).filter((n) => n.pushPending).length;
    await db.insert(s.pushSubscriptions).values({ userId: ben.id, endpoint: "https://fcm.googleapis.com/fcm/send/test", p256dh: "x", auth: "y" });
    await held();
    await ok(setMemberActiveAction({ userId: ben.id, active: false }));
    assert.equal(await pending(), 0);
    await held();
    assert.equal((await flushHeldPushes()).users, 0);
    assert.equal(await pending(), 0);
    assert.equal((await push.sendPushToUser(ben.id, { title: "Test" })).devices, 0);

    demo.syncConnection = async () => ({ accounts: [], holdings: [], warnings: [], transactions: [] });
    const ids = [own, ours, behind].map((a) => a.connectionId!);
    assert.equal((await runScheduledSyncs(ids)).length, 2, "the shared account's feeds go on");
    const synced = await db.select({ id: s.syncLogs.connectionId }).from(s.syncLogs).where(eq(s.syncLogs.householdId, house.id));
    assert.deepEqual(new Set(synced.map((r) => r.id)), new Set(ids.slice(1)));
    await ok(setMemberActiveAction({ userId: ben.id, active: true }));
    assert.equal((await runScheduledSyncs(ids.slice(0, 1))).length, 1);
  });

  scenario("changing the currency says nothing of the others' private accounts", async () => {
    const { setHouseholdCurrencyAction } = load("@/lib/actions/household") as typeof import("@/lib/actions/household");
    const ben = await person("Ben", "admin");
    const cards = await account({ accountClass: "investment" });
    const item = { accountId: cards.id, householdId: house.id, kind: "bullion" as const, name: "Test coin", quantity: 1, boughtOn: day(-9), costCents: 100 };
    await db.insert(s.collectionItems).values([1, 2].map(() => ({ ...item, pricing: { pricing: { source: "metal", metal: "gold", weightMicroOz: 1, purityPpm: 999_000 }, follow: true } as never })));
    me = ben;
    const r = await setHouseholdCurrencyAction({ currency: "EUR" });
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.ok ? "" : r.error, /\d/);
    await db.update(s.collectionItems).set({ pricing: null }).where(eq(s.collectionItems.accountId, cards.id));
    assert.equal(await ok(setHouseholdCurrencyAction({ currency: "EUR" })), null);
  });

  scenario("another member's private bill hides no suggestion", async (ann) => {
    const { detectSuggestions } = load("@/lib/data/recurring") as typeof import("@/lib/data/recurring");
    const ben = await person("Ben");
    const his = await account({ provider: "demo", owner: ben });
    const ours = await account({ provider: "demo", shared: [[ben, "editor"]] });
    for (const a of [his, ours]) await put(a, ...[-64, -34, -4].map((d): [number, number, string] => [-15_000, d, "Acme Therapy"]));
    const found = async (user: SessionUser) => {
      const list = await access.listAccessibleAccounts(as(user), "all");
      return (await detectSuggestions(as(user), list, day(0))).map((p) => (p.accountId === his.id ? "his" : "ours")).sort();
    };
    assert.deepEqual([await found(ann), await found(ben)], [["ours"], ["his", "ours"]]);
    const bill = { householdId: house.id, name: "Therapy", payee: "Acme Therapy", merchantKey: "acme therapy", amountCents: -15_000, frequency: "monthly" as const, anchorDate: day(-4) };
    const [any] = await db.insert(s.recurringSeries).values({ ...bill, scope: "personal", ownerUserId: ann.id }).returning();
    assert.deepEqual([await found(ann), await found(ben)], [[], ["his", "ours"]], "hers, on no account in particular");
    await db.update(s.recurringSeries).set({ accountId: ours.id }).where(eq(s.recurringSeries.id, any.id));
    assert.deepEqual([await found(ann), await found(ben)], [[], ["his", "ours"]], "hers, on the shared account");
    await db.update(s.recurringSeries).set({ dismissedAt: new Date() }).where(eq(s.recurringSeries.id, any.id));
    assert.deepEqual([await found(ann), await found(ben)], [[], ["his"]], "dismissed there: for everyone who sees it");
    await db.update(s.recurringSeries).set({ dismissedAt: null, scope: "family", ownerUserId: ann.id }).where(eq(s.recurringSeries.id, any.id));
    assert.deepEqual([await found(ann), await found(ben)], [[], ["his"]]);
  });

  scenario("a family report doesn't name an account that went private since", async (ann) => {
    const { getSavedReport, listSavedReports } = load("@/lib/data/saved-reports") as typeof import("@/lib/data/saved-reports");
    const { getCustomReport } = load("@/lib/data/report-pages") as typeof import("@/lib/data/report-pages");
    const { DEFAULT_CUSTOM } = load("@/lib/finance/custom-report") as typeof import("@/lib/finance/custom-report");
    const ben = await person("Ben");
    const [a, b] = [await account({ shared: [[ben, "editor"]] }), await account({ shared: [[ben, "editor"]] })];
    await put(a, [-500, 0]);
    await put(b, [-700, 0]);
    const definition = { ...DEFAULT_CUSTOM, period: "month" as const, accounts: { mode: "only" as const, values: [a.id] }, scope: "family" as const };
    const [r] = await db.insert(s.savedReports).values({ householdId: house.id, scope: "family", createdByUserId: ann.id, name: "Test", definition }).returning();
    await ok(A.setAccountVisibilityAction({ accountId: a.id, visibility: "personal" }));
    const seenBy = async (user: SessionUser) => [await getSavedReport(as(user), r.id), ...(await listSavedReports(as(user)))].map((x) => x!.definition.accounts.values);
    assert.deepEqual(await seenBy(ann), [[a.id], [a.id]]);
    const his = await seenBy(ben);
    assert.ok(!JSON.stringify(his).includes(a.id));
    assert.deepEqual(his.map((v) => v.length), [1, 1], "still a filter: dropped, the report would count every account");
    const shown = (await getSavedReport(as(ben), r.id))!;
    assert.equal((await getCustomReport(as(ben), "family", shown.definition, { month: day(0).slice(0, 7), today: day(0) })).report.total, 0);
  });

  scenario("a stranger's private thing and one that isn't there get the same answer", async (ann) => {
    const { setBudgetTargetAction } = load("@/lib/actions/budget") as typeof import("@/lib/actions/budget");
    const { updateMemoryAction } = load("@/lib/actions/learning") as typeof import("@/lib/actions/learning");
    const { lockPdfStatementAction } = load("@/lib/actions/statements") as typeof import("@/lib/actions/statements");
    const ben = await person("Ben");
    const [group] = await db.insert(s.categoryGroups).values({ householdId: house.id, scope: "personal", ownerUserId: ann.id, name: "Hers", kind: "variable" }).returning();
    const [hers] = await db.insert(s.categories).values({ householdId: house.id, groupId: group.id, scope: "personal", ownerUserId: ann.id, name: "Hers" }).returning();
    const hidden = await account();
    const batch = await statement(hidden, [-20, 10_000], [-10, 10_000]);
    const linked = await account({ provider: "demo" });
    me = ben;
    const his = await account();
    const [row] = await put(his, [-100, -1]);
    const [memory] = await db.insert(s.merchantMemory).values({ householdId: house.id, ownerUserId: ben.id, merchantKey: "cedar shop", cleanPayee: "Cedar Shop" }).returning();
    const said = async (answer: Promise<{ ok: boolean }>) => ((await answer) as { error?: string }).error ?? "done";
    const both = async (name: string, ask: (id: string) => Promise<{ ok: boolean }>, id: string) => {
      const [a, b] = [await said(ask(id)), await said(ask(randomUUID()))];
      assert.notEqual(a, "done", name);
      assert.equal(a, b, name);
    };
    await both("category of a transaction", (id) => Tr.updateTransactionAction({ id: row.id, categoryId: id }), hers.id);
    await both("category of several", (id) => Tr.bulkCategorizeAction({ ids: [row.id], categoryId: id }), hers.id);
    await both("category of an entry", (id) => M.addTransactionAction({ entryId: randomUUID(), accountId: his.id, date: day(-1), amount: "1.00", direction: "out", payee: "Test", categoryId: id, notes: null }), hers.id);
    await both("budget", (id) => setBudgetTargetAction({ categoryId: id, month: day(0).slice(0, 7), amount: "10.00" }), hers.id);
    await both("memory", (id) => updateMemoryAction({ id: memory.id, categoryId: id, cleanPayee: "Cedar Shop", confirmed: true }), hers.id);
    await both("statement", (id) => lockPdfStatementAction({ batchId: id }), batch);
    await both("connection", (id) => C.deleteConnectionAction({ connectionId: id }), linked.connectionId!);
  });

  // ---- what a feed doesn't say -------------------------------------------------------------------------

  scenario("a feed that only stops listing pending charges: each becomes its posted row, or goes", async () => {
    const a = await account({ provider: "demo" });
    /** A sync of all this feed has, as SimpleFIN answers. */
    const all = async (...list: ReturnType<typeof bank>[]) => {
      answers({ transactions: list.map((t) => ({ ...t, accountExternalId: a.externalId })), pendingListedFor: [a.externalId] });
      assert.equal((await runConnectionSync(a.connectionId!, { trigger: "manual", userId: me.id })).status, "success");
    };
    const hold = (id: string, cents: number, name: string, d = -3) => bank(id, cents, { pending: true, description: name, date: day(d) });
    const now = async () => (await rowsOf(a)).map((r) => `${r.externalId} ${r.amountCents} ${r.status}${r.notes ? ` ${r.notes}` : ""}`).sort();
    await all(hold("p1", -1000, "Cedar Shop"), hold("p2", -5000, "Corner Bistro"), hold("p3", -700, "Birch Shop"), hold("p4", -900, "Maple Shop"));
    const byId = async (ext: string) => (await rowsOf(a)).find((r) => r.externalId === ext)!;
    const first = await byId("p1");
    for (const [ext, notes] of [["p1", "Lunch"], ["p2", "Dinner"], ["p4", "Mine"]]) await ok(Tr.updateTransactionAction({ id: (await byId(ext)).id, notes }));
    // p1 posted, p2 posted with a tip, p3 cancelled, p4 between the two: neither pending nor posted today.
    const posted = [bank("f1", -1000, { date: day(-2) }), bank("f2", -6000, { description: "Corner Bistro", date: day(-1) })];
    await all(...posted);
    assert.deepEqual(await now(), ["f1 -1000 posted Lunch", "f2 -6000 posted Dinner", "p4 -900 pending Mine"]);
    assert.equal((await byId("f1")).id, first.id, "the same row");
    await all(...posted, bank("f4", -900, { description: "Maple Shop", date: day(0) }));
    assert.deepEqual(await now(), ["f1 -1000 posted Lunch", "f2 -6000 posted Dinner", "f4 -900 posted Mine"]);

    // Listed pending and posted at once, then only posted: one charge, with what it was given meanwhile.
    await all(...posted, hold("p5", -4400, "Aspen Shop"));
    await ok(Tr.updateTransactionAction({ id: (await byId("p5")).id, notes: "Both" }));
    await all(...posted, hold("p5", -4400, "Aspen Shop"), bank("f5", -4400, { description: "Aspen Shop", date: day(-1) }));
    assert.equal((await rowsOf(a)).length, 5);
    await all(...posted, bank("f5", -4400, { description: "Aspen Shop", date: day(-1) }));
    assert.deepEqual((await now()).filter((r) => r.includes("4400")), ["f5 -4400 posted Both"]);
    // One that was here before the hold isn't what it became, whatever it cost.
    await all(...posted, hold("p6", -1000, "Cedar Shop", -1));
    await all(...posted);
    assert.deepEqual((await now()).filter((r) => r.includes(" -1000 ")), ["f1 -1000 posted Lunch"]);
    // An account it didn't answer for in full keeps what it has.
    await all(...posted, hold("p7", -100, "Cedar Shop"));
    await sync(a, []);
    assert.equal((await byId("p7")).status, "pending");
  });

  scenario("a merged feed's pending charge finds its posted row too, shared with the other feed or not", async () => {
    const [kept, feed] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    await sync(kept, [bank("k0", -100)]);
    await merge(kept, feed);
    const all = async (...list: ReturnType<typeof bank>[]) => {
      answers({ transactions: list.map((t) => ({ ...t, accountExternalId: feed.externalId })), pendingListedFor: [feed.externalId] });
      assert.equal((await runConnectionSync(feed.connectionId!, { trigger: "manual", userId: me.id })).status, "success");
    };
    // One only this feed has, one the kept account's feed has as well.
    await sync(kept, [bank("k0", -100), bank("k1", -2000, { pending: true, description: "Birch Shop" })]);
    await all(bank("p1", -1000, { pending: true }), bank("p2", -2000, { pending: true, description: "Birch Shop" }));
    assert.equal((await rowsOf(kept)).length, 3);
    await all(bank("f1", -1000), bank("f2", -2000, { description: "Birch Shop" }));
    assert.deepEqual((await rowsOf(kept)).map((r) => r.amountCents).sort(), [-100, -1000, -2000], "nothing twice");
    assert.ok((await rowsOf(kept)).every((r) => r.status === "posted"));
    const links = await db.select().from(s.transactionAliases).where(eq(s.transactionAliases.accountId, feed.id));
    assert.deepEqual(links.map((l) => l.externalId).sort(), ["f1", "f2"]);
  });

  scenario("a feed without a balance today leaves the last known one, and never records $0", async () => {
    const a = await account({ provider: "demo", cents: 5_000_00, currency: "EUR", accountClass: "investment" });
    await db.update(s.accounts).set({ balanceUpdatedAt: new Date(Date.now() - 86_400_000) }).where(eq(s.accounts.id, a.id));
    const [before] = await db.select().from(s.accounts).where(eq(s.accounts.id, a.id));
    const said = { name: "Test", accountClass: "investment" as const, currency: "", currentBalanceCents: null };
    answers({ accounts: [{ ...said, externalId: a.externalId }, { ...said, externalId: "new" }] });
    assert.equal((await runConnectionSync(a.connectionId!, { trigger: "manual", userId: me.id })).status, "success");
    const [after] = await db.select().from(s.accounts).where(eq(s.accounts.id, a.id));
    assert.deepEqual([after.currentBalanceCents, after.balanceUpdatedAt, after.currency], [before.currentBalanceCents, before.balanceUpdatedAt, "EUR"]);
    const [fresh] = await db.select().from(s.accounts).where(and(eq(s.accounts.connectionId, a.connectionId!), eq(s.accounts.externalId, "new")));
    const { captureMissingSnapshots } = load("@/lib/providers/snapshots") as typeof import("@/lib/providers/snapshots");
    const days = async () => (await db.select().from(s.accountBalanceSnapshots).where(eq(s.accountBalanceSnapshots.accountId, fresh.id))).map((r) => r.balanceCents);
    await captureMissingSnapshots(db, house.id, day(0));
    assert.deepEqual([fresh.balanceUpdatedAt, await days()], [null, []]);
    answers({ accounts: [{ ...said, externalId: "new", currency: "USD", currentBalanceCents: 7_000_00 }] });
    await runConnectionSync(a.connectionId!, { trigger: "manual", userId: me.id });
    assert.deepEqual(await days(), [7_000_00]);
  });

  // ---- a row is a split or a transfer, never both ----------------------------------------------------

  /** How each row stands: split (with its parts' sum), transfer, category. Refuses a mix that no page can show. */
  async function shapes(a: Account) {
    const rows = await rowsOf(a);
    return Promise.all(rows.map(async (r) => {
      const parts = await db.select().from(s.transactionSplits).where(eq(s.transactionSplits.transactionId, r.id));
      assert.ok(!(r.isSplit && (r.isTransfer || r.transferPairId || r.categoryId)), `split and ${r.isTransfer ? "a transfer" : r.categoryId ? "in a category" : "linked"}`);
      assert.equal(parts.length > 0, r.isSplit, "parts only on a split row");
      if (r.isSplit) assert.equal(parts.reduce((n, p) => n + p.amountCents, 0), r.amountCents);
      if (r.transferPairId) assert.ok(r.isTransfer, "a linked side is a transfer");
      return r.isSplit ? "split" : r.isTransfer ? "transfer" : r.categoryId ? "category" : "plain";
    }));
  }
  const splitIt = (id: string, a: number, b: number) => ok(Tr.saveSplitsAction({ id, parts: [{ categoryId: null, amountCents: a }, { categoryId: null, amountCents: b }] }));
  const shopRule = (actions: object, name = "Cedar") => ok(R.saveRuleAction({ name, scope: "personal", isEnabled: true, stopProcessing: false, conditions: { payee: { op: "contains", value: name.toLowerCase() } }, actions } as never)) as Promise<{ id: string }>;
  const twoCategories = async () => {
    const [group] = await db.insert(s.categoryGroups).values({ householdId: house.id, scope: "family", name: "Test", kind: "variable" }).returning();
    return db.insert(s.categories).values(["One", "Two"].map((name) => ({ householdId: house.id, groupId: group.id, scope: "family" as const, name }))).returning();
  };

  scenario("a rule never makes a split row a transfer", async () => {
    const a = await account({ provider: "demo" });
    const [row] = await put(a, [-1000, -3]);
    await splitIt(row.id, -400, -600);
    const rule = await shopRule({ setTransfer: true });
    await ok(R.applyRuleAction({ id: rule.id, includeEdited: true }));
    assert.deepEqual(await shapes(a), ["split"]);
  });

  scenario("a pending charge's split or transfer stays the one it is when it posts", async () => {
    const [one, two] = await twoCategories();
    const a = await account({ provider: "demo" });
    await sync(a, [bank("p1", -1000, { pending: true }), bank("p2", -2000, { pending: true, description: "Birch Shop" })]);
    const pendingRow = async (cents: number) => (await rowsOf(a)).find((r) => r.amountCents === cents)!;
    await splitIt((await pendingRow(-1000)).id, -400, -600);
    await ok(Tr.setTransferAction({ id: (await pendingRow(-2000)).id, isTransfer: true }));
    await shopRule({ setTransfer: true });
    await shopRule({ split: { mode: "percent", parts: [{ categoryId: one.id, bps: 5000 }, { categoryId: two.id, bps: 5000 }] } }, "Birch");
    await sync(a, [posts("f1", -1000, "p1"), { ...posts("f2", -2000, "p2"), description: "Birch Shop" }], ["p1", "p2"]);
    assert.deepEqual(await shapes(a), ["transfer", "split"]);

    // The posted row was here already as a row of its own, a transfer through a rule: the split a person made wins.
    const b = await account({ provider: "demo" });
    await sync(b, [bank("q1", -3000, { pending: true, description: "Cedar Shop 2" })]);
    await ok(Tr.setTransferAction({ id: (await rowsOf(b))[0].id, isTransfer: false }));
    await splitIt((await rowsOf(b))[0].id, -1000, -2000);
    await db.insert(s.transactions).values({ householdId: house.id, accountId: b.id, externalId: "g1", date: day(-4), amountCents: -3000, currency: "USD", rawDescription: "Cedar Shop 2", payee: "Cedar Shop 2", isTransfer: true });
    const { carrySplitTo, loadSplitParts } = load("@/lib/finance/splits") as typeof import("@/lib/finance/splits");
    const [from, to] = await rowsOf(b);
    const parts = (await loadSplitParts(db, [from.id])).get(from.id)!;
    await db.transaction((tx) => carrySplitTo(tx, to.id, -3000, parts, "user"));
    assert.deepEqual(await shapes(b), ["split", "split"]);
    // One a person marked stays a transfer.
    await db.update(s.transactions).set({ isTransfer: true, transferUserSet: true, isSplit: false }).where(eq(s.transactions.id, to.id));
    await db.delete(s.transactionSplits).where(eq(s.transactionSplits.transactionId, to.id));
    assert.equal(await db.transaction((tx) => carrySplitTo(tx, to.id, -3000, parts, "user")), "kept-transfer");
    assert.deepEqual(await shapes(b), ["split", "transfer"]);
  });

  scenario("merging keeps what a person decided on either copy, and never half of two things", async (ann) => {
    const [one, two] = await twoCategories();
    type Row = Partial<S["transactions"]["$inferInsert"]>;
    /** Two feeds with one charge each, standing like this, merged; how the kept row stands then. */
    async function merged(kept: Row & { parts?: string }, feed: Row & { parts?: string }) {
      const [a, b] = [await account({ provider: "demo" }), await account({ provider: "demo" })];
      for (const [acct, { parts, ...row }] of [[a, kept], [b, feed]] as const) {
        const [r] = await put(acct, [-1000, -3]);
        await db.update(s.transactions).set({ ...row, ...(parts ? { isSplit: true, categoryId: null, categorizedBy: parts as "user" | "rule" } : {}) }).where(eq(s.transactions.id, r.id));
        if (parts) await db.insert(s.transactionSplits).values([one, two].map((c, i) => ({ transactionId: r.id, categoryId: c.id, amountCents: i ? -400 : -600, sortOrder: i })));
      }
      await merge(a, b);
      assert.equal((await rowsOf(b)).length, 0);
      return (await shapes(a))[0];
    }
    const byPerson = { userModifiedAt: new Date(), userModifiedBy: ann.id };
    assert.equal(await merged({ isTransfer: true }, { parts: "user", ...byPerson }), "split", "a rule's transfer gives way to a person's split");
    assert.equal(await merged({ isTransfer: true, transferUserSet: true, ...byPerson }, { parts: "rule" }), "transfer");
    assert.equal(await merged({ parts: "rule" }, { isTransfer: true, transferUserSet: true, ...byPerson }), "transfer");
    assert.equal(await merged({ parts: "rule" }, { categoryId: one.id, categorizedBy: "user", ...byPerson }), "category");
    assert.equal(await merged({ parts: "rule" }, { categoryId: one.id, categorizedBy: "memory" }), "split");
    assert.equal(await merged({ parts: "rule" }, { parts: "user", ...byPerson }), "split");
    assert.equal(await merged({ parts: "user", ...byPerson }, { isTransfer: true, transferUserSet: true, ...byPerson }), "split", "both decided: the kept account's");

    // Said to be no transfer on one copy, matched as one on the other.
    const [a, b, other] = [await account({ provider: "demo" }), await account({ provider: "demo" }), await account({ provider: "demo" })];
    const [[mine], [half], [copy]] = [await put(a, [-5000, -3]), await put(other, [5000, -3]), await put(b, [-5000, -3])];
    await db.update(s.transactions).set({ isTransfer: true, transferPairId: half.id }).where(eq(s.transactions.id, mine.id));
    await db.update(s.transactions).set({ isTransfer: true, transferPairId: mine.id }).where(eq(s.transactions.id, half.id));
    await db.update(s.transactions).set({ isTransfer: false, transferUserSet: true, ...byPerson }).where(eq(s.transactions.id, copy.id));
    await db.update(s.households).set({ transferAutoMatch: false }).where(eq(s.households.id, house.id));
    await merge(a, b);
    assert.deepEqual([await shapes(a), await shapes(other)], [["plain"], ["plain"]]);
  });

  scenario("undoing a statement gives no category back to a row a rule has split since", async () => {
    const [one, two] = await twoCategories();
    const card = await account({ accountClass: "credit_card", cents: -1000 });
    await db.insert(s.transactions).values({
      householdId: house.id, accountId: card.id, externalId: "email:test", date: day(-5), amountCents: -1000, currency: "USD", rawDescription: "Cedar Shop", payee: "Cedar Shop", merchantKey: "cedar shop", categoryId: one.id, categorizedBy: "memory",
    });
    const [alert] = await rowsOf(card);
    const batch = await importRows([], { fileName: "test.pdf", totalRows: 1, confirm: [{ id: alert.id, row: fileRow(card, -1000) }] } as never);
    assert.equal((await rowsOf(card))[0].status, "reconciled");
    const rule = await shopRule({ split: { mode: "percent", parts: [{ categoryId: one.id, bps: 5000 }, { categoryId: two.id, bps: 5000 }] } });
    await ok(R.applyRuleAction({ id: rule.id }));
    assert.deepEqual(await shapes(card), ["split"]);
    await undo(batch.batchId);
    assert.deepEqual(await shapes(card), ["split"]);
  });

  // ---- backups ----------------------------------------------------------------------------------

  const PASS = "synthetic test passphrase";
  /** The backup as a server that had run this many migrations would have made it. */
  async function madeAt(file: Buffer, migrations: number) {
    const { openBackup, sealBackup } = await import("@/lib/backup/format");
    const [first, ...rest] = (await openBackup(file, PASS)).plaintext.toString("utf8").split("\n");
    return sealBackup(Buffer.from([JSON.stringify({ ...JSON.parse(first), migrations }), ...rest].join("\n")), PASS);
  }

  scenario("a restored older backup catches up with what updates did to stored rows since, and only then", async (ann) => {
    const { buildHouseholdBackup, restoreHouseholdBackup } = await import("@/lib/backup/household");
    const { encryptString } = await import("@/lib/crypto");
    const { paperlessTokenAad } = await import("@/lib/paperless/aad");
    const { totpSecretAad } = await import("@/lib/auth/totp");
    // Counts in Canadian dollars, its cash account still saved as US dollars, beside a real account in euros.
    await db.update(s.households).set({ baseCurrency: "CAD" }).where(eq(s.households.id, house.id));
    const cash = await account();
    const euros = await account({ provider: "demo", currency: "EUR" });
    const dollars = await account({ provider: "demo" });
    for (const [a, currency] of [[cash, "USD"], [euros, "EUR"], [dollars, "USD"]] as const) {
      await db.insert(s.transactions).values({ householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(-3), amountCents: -500, currency, rawDescription: "Cedar Shop", payee: "Cedar Shop" });
    }
    // A feed still shared though the account it is hidden behind isn't; a two-factor setup begun and left; a Paperless link.
    const kept = await account({ provider: "demo" });
    const feed = await account({ provider: "demo", shared: [] });
    await db.update(s.accounts).set({ mergedIntoId: kept.id }).where(eq(s.accounts.id, feed.id));
    await db.update(s.users).set({ totpSecretEncrypted: encryptString("TESTSECRET", totpSecretAad(ann.id)) }).where(eq(s.users.id, ann.id));
    await db.insert(s.paperlessLinks).values({ householdId: house.id, userId: ann.id, baseUrl: "http://paperless.test:8000/sub", encryptedToken: encryptString("token", paperlessTokenAad(ann.id)) });

    const state = async () => {
      const accounts = new Map((await db.select().from(s.accounts).where(eq(s.accounts.householdId, house.id))).map((a) => [a.id, a]));
      const rows = new Map((await db.select().from(s.transactions).where(eq(s.transactions.householdId, house.id))).map((t) => [t.accountId, t.currency]));
      const [h] = await db.select().from(s.households).where(eq(s.households.id, house.id));
      const [u] = await db.select().from(s.users).where(eq(s.users.id, ann.id));
      return {
        currencies: [cash, euros, dollars].map((a) => [accounts.get(a.id)!.currency, rows.get(a.id)]),
        feed: accounts.get(feed.id)!.visibility,
        servers: h.paperlessAddresses,
        setup: u.totpSecretEncrypted !== null,
      };
    };
    const before = await state();
    assert.deepEqual(before, { currencies: [["USD", "USD"], ["EUR", "EUR"], ["USD", "USD"]], feed: "shared", servers: [], setup: true });
    const { file, unreadable } = await buildHouseholdBackup(as(ann), PASS, { notifyMembers: false });
    assert.deepEqual(unreadable, []);

    // Made by this version: exactly as it was.
    const same = await restoreHouseholdBackup(as(ann), file, PASS);
    assert.deepEqual([same.olderVersion, same.unreadable], [false, []]);
    assert.deepEqual(await state(), before);
    // Made just before each update: what came after it is done, what came before isn't.
    await restoreHouseholdBackup(as(ann), await madeAt(file, 38), PASS);
    assert.deepEqual(await state(), { ...before, servers: ["http://paperless.test:8000"], setup: false });
    assert.equal((await restoreHouseholdBackup(as(ann), await madeAt(file, 35), PASS)).olderVersion, true);
    assert.deepEqual(await state(), { currencies: [["CAD", "CAD"], ["EUR", "EUR"], ["USD", "USD"]], feed: "personal", servers: ["http://paperless.test:8000"], setup: false });
  });

  scenario("what a merchant is called on a private account alone leaves family memory when an old backup comes back", async (ann) => {
    const { buildHouseholdBackup, restoreHouseholdBackup } = await import("@/lib/backup/household");
    const mine = await account();
    const ours = await account({ shared: [] });
    for (const [a, key] of [[mine, "cedar shop"], [ours, "birch shop"], [mine, "birch shop"]] as const) {
      await db.insert(s.transactions).values({ householdId: house.id, accountId: a.id, externalId: randomUUID(), date: day(-3), amountCents: -500, currency: "USD", rawDescription: key, payee: key, merchantKey: key });
    }
    await db.insert(s.merchantMemory).values(["cedar shop", "birch shop"].map((merchantKey) => ({ householdId: house.id, ownerUserId: null, merchantKey, cleanPayee: merchantKey })));
    const { file } = await buildHouseholdBackup(as(ann), PASS, { notifyMembers: false });
    await restoreHouseholdBackup(as(ann), await madeAt(file, 3), PASS);
    const memory = await db.select().from(s.merchantMemory).where(eq(s.merchantMemory.householdId, house.id));
    assert.deepEqual(memory.map((m) => [m.merchantKey, m.ownerUserId]).sort(), [["birch shop", null], ["cedar shop", ann.id]]);
  });

  scenario("a backup names the saved keys it couldn't read, and the last one that had them all stays", async (ann) => {
    const { mkdtemp, readdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { encryptJson, encryptString } = await import("@/lib/crypto");
    const { connectionCredentialsAad } = await import("@/lib/providers/config");
    const { buildHouseholdBackup, inspectHouseholdBackup, restoreHouseholdBackup } = await import("@/lib/backup/household");
    const { deleteBackupSchedule, getBackupSchedule, runHouseholdBackup, saveBackupSchedule } = await import("@/lib/backup/scheduled");
    const feeds = [await account({ provider: "demo" }), await account({ provider: "demo" })];
    const set = (feed: Account, encryptedCredentials: string) => db.update(s.connections).set({ encryptedCredentials }).where(eq(s.connections.id, feed.connectionId!));
    for (const f of feeds) await set(f, encryptJson({}, connectionCredentialsAad(f.connectionId!)));

    const dir = await mkdtemp(path.join(tmpdir(), "wyvern-backups-"));
    const usual = process.env.BACKUP_DIR;
    process.env.BACKUP_DIR = dir;
    const run = async () => {
      await new Promise((r) => setTimeout(r, 1_100)); // file names go by the second
      const r = await runHouseholdBackup(house.id, "manual");
      assert.ok(r.ok, r.error ?? "");
      return r;
    };
    const told = async () => (await db.select().from(s.notifications).where(eq(s.notifications.userId, ann.id))).filter((n) => n.dedupeKey?.startsWith("backup-unreadable:")).length;
    try {
      await saveBackupSchedule(house.id, ann.id, PASS);
      const good = await run();
      assert.deepEqual([good.unreadable, await told()], [[], 0]);

      // Saved under another key: opens nothing here.
      for (const f of feeds) await set(f, encryptString("{}", "some other key's"));
      const what = ["bank connections (2)"];
      const first = await run();
      const second = await run();
      assert.deepEqual([first.unreadable, second.unreadable], [what, what]);
      // One a day is kept, and the last whole one besides.
      assert.deepEqual((await readdir(dir)).sort(), [good.fileName, second.fileName].sort());
      assert.equal(await told(), 1, "said once");
      assert.deepEqual((await getBackupSchedule(house.id))?.last?.unreadable, what);

      const { file, unreadable } = await buildHouseholdBackup(as(ann), PASS, { notifyMembers: false });
      assert.deepEqual(unreadable, what);
      assert.deepEqual((await inspectHouseholdBackup(as(ann), file, PASS)).unreadable, what);
      assert.deepEqual((await restoreHouseholdBackup(as(ann), file, PASS)).unreadable, what);

      // Entered again: the next one is whole, and the older ones go.
      for (const f of feeds) await set(f, encryptJson({}, connectionCredentialsAad(f.connectionId!)));
      const whole = await run();
      assert.deepEqual([whole.unreadable, await readdir(dir)], [[], [whole.fileName]]);
    } finally {
      await deleteBackupSchedule(house.id);
      if (usual === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = usual;
      await rm(dir, { recursive: true, force: true });
    }
  });

  // ---- a shared collection ----------------------------------------------------------------------

  scenario("a collection's item sold, or changed, by two people at once is never more than there was", async (ann) => {
    const Co = load("@/lib/actions/collections") as typeof import("@/lib/actions/collections");
    const { itemShown } = load("@/lib/finance/collections") as typeof import("@/lib/finance/collections");
    await person("Ben");
    const { id: accountId } = await ok(Co.createCollectionAction({ name: "Coins", visibility: "shared" }));
    const form = { accountId, kind: "coin" as const, name: "Test coin", quantity: 5, boughtOn: day(-9), cost: "500" };
    const items = async () => (await db.select().from(s.collectionItems).where(eq(s.collectionItems.accountId, accountId))).sort((a, b) => a.quantity - b.quantity || Number(!!a.soldOn) - Number(!!b.soldOn));
    const said = async () => (await items()).map((i) => `${i.quantity} for ${i.costCents / 100}${i.soldOn ? " sold" : ""}`);
    const sale = (id: string, quantity: number) => Co.sellCollectionItemAction({ id, quantity, soldOn: day(-1), price: "600" });

    const { id } = await ok(Co.saveCollectionItemAction(form));
    const answers = await Promise.all([sale(id, 4), sale(id, 4)]);
    assert.deepEqual(answers.map((a) => a.ok).sort(), [false, true]);
    assert.match(answers.find((a) => !a.ok)!.ok === false ? (answers.find((a) => !a.ok) as { error: string }).error : "", /only 1/);
    assert.deepEqual(await said(), ["1 for 100", "4 for 400 sold"]);

    // The window opened before the sale: its old quantity and cost must not come back.
    const before = itemShown({ ...(await items())[0], quantity: 5, costCents: 50_000, notes: null } as never, false);
    await refused(Co.saveCollectionItemAction({ ...form, id, notes: "in the safe", shown: before }), /changed since you opened it/);
    assert.deepEqual(await said(), ["1 for 100", "4 for 400 sold"]);
    const now = itemShown((await items())[0] as never, false);
    await ok(Co.saveCollectionItemAction({ ...form, id, quantity: 1, cost: "100", notes: "in the safe", shown: now }));
    assert.equal((await items())[0].notes, "in the safe");

    // A cost line changes the other costs, not what the form writes; the whole sold twice is sold once.
    await ok(Co.saveCollectionCostAction({ itemId: id, kind: "other", paidOn: day(-2), label: "Grading", amount: "20" }));
    await ok(Co.saveCollectionItemAction({ ...form, id, quantity: 1, cost: "100", notes: "at the bank", shown: { ...now, notes: "in the safe" } }));
    assert.equal((await items())[0].otherCostsCents, 2_000);
    assert.deepEqual((await Promise.all([sale(id, 1), sale(id, 1)])).map((a) => a.ok).sort(), [false, true]);
    await refused(Co.saveCollectionItemAction({ ...form, id, quantity: 1, boughtOn: day(0) }), /sold before that date/);
    assert.equal(ann.role, "owner");
  });

  // ---- figures and lists several people share -----------------------------------------------------

  scenario("money between two shared accounts is no money put into them", async () => {
    const { getHouseholdSplitSummary } = load("@/lib/data/budget") as typeof import("@/lib/data/budget");
    const ben = await person("Ben");
    const both: [SessionUser, Level][] = [[ben, "editor"]];
    const joint = await account({ provider: "demo", shared: both });
    const card = await account({ provider: "demo", accountClass: "credit_card", cents: -1, shared: both });
    const own = await account({ provider: "demo" });
    const on = { date: day(0) };
    await sync(card, [bank("c1", -30_000, on), bank("c2", 20_000, { ...on, description: "Payment thank you" })]);
    await sync(joint, [bank("j1", -20_000, { ...on, description: "Card payment" }), bank("j2", 50_000, { ...on, description: "Transfer in" })]);
    await sync(own, [bank("o1", -50_000, { ...on, description: "To joint" })]);
    const { matchTransfersNowAction } = load("@/lib/actions/transfers") as typeof import("@/lib/actions/transfers");
    await ok(matchTransfersNowAction());
    const split = await getHouseholdSplitSummary(as(me), day(0).slice(0, 7), null);
    assert.deepEqual([split.sharedExpenseCents, split.fundingTransfersCents, split.netSharedCents], [30_000, 50_000, 20_000]);
  });

  scenario("a card that came twice and was merged by mistake leaves nothing behind when both are taken out again", async () => {
    for (const order of [[1, 2], [2, 1]]) {
      const feeds: Account[] = [];
      for (let i = 0; i < 3; i++) feeds.push(await account({ provider: "demo", accountClass: "credit_card", cents: -1 }));
      const says = [
        [bank("a1", -1_000, { description: "Oak Books" })],
        [bank("b1", -5_000, { description: "Harbor Grill" })],
        [bank("b9", -5_000, { description: "Harbor Grill", date: day(-4) })],
      ];
      const all = async () => {
        for (const i of [0, 1, 2]) await sync(feeds[i], says[i]);
      };
      const amounts = async () => Promise.all(feeds.map(async (f) => (await rowsOf(f)).map((r) => r.amountCents)));
      await all();
      await ok(A.mergeAccountsAction({ keepId: feeds[0].id, mergeIds: [feeds[1].id, feeds[2].id] }));
      assert.deepEqual((await amounts())[0], [-5_000, -1_000]);
      const [shared] = (await rowsOf(feeds[0])).filter((r) => r.amountCents === -5_000);
      await ok(Tr.updateTransactionAction({ id: shared.id, notes: "dinner" }));
      for (const i of order) await ok(A.unmergeAccountAction({ accountId: feeds[i].id }));
      assert.deepEqual(await amounts(), [[-1_000], [-5_000], [-5_000]]);
      await all();
      assert.deepEqual(await amounts(), [[-1_000], [-5_000], [-5_000]], "and syncs bring nothing back");
      assert.deepEqual([(await rowsOf(feeds[1]))[0].notes, (await rowsOf(feeds[2]))[0].notes, (await rowsOf(feeds[2]))[0].date], ["dinner", "dinner", day(-4)]);
    }
  });

  scenario("a feed that is taken out again takes the balances it brought with it", async () => {
    const past = (a: Account, days: Record<number, number>) =>
      db.insert(s.accountBalanceSnapshots).values(Object.entries(days).map(([n, balanceCents]) => ({ accountId: a.id, snapshotDate: day(Number(n)), balanceCents, source: "sync" as const })));
    const at = (a: Account, minutes: number) => db.update(s.accounts).set({ balanceUpdatedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(s.accounts.id, a.id));
    for (const order of [[1, 2], [2, 1]]) {
      const [a, b1, b2] = [await account({ provider: "demo", accountClass: "credit_card", cents: -100 }), await account({ provider: "demo", accountClass: "credit_card", cents: -5_000 }), await account({ provider: "demo", accountClass: "credit_card", cents: -5_000 })];
      await past(a, { "-3": -90, 0: -100 });
      await past(b1, { "-30": -4_000, "-3": -4_500, 0: -5_000 });
      await past(b2, { "-40": -3_000, "-30": -4_000, 0: -5_000 });
      await at(a, 30);
      await at(b1, 10);
      await at(b2, 20);
      const all = async () => Promise.all([a, b1, b2].map(balancesOf));
      const before = await all();
      await ok(A.mergeAccountsAction({ keepId: a.id, mergeIds: [b1.id, b2.id] }));
      assert.deepEqual((await all())[0], { current: -5_000, "-40": "-3000 sync", "-30": "-4000 sync", "-3": "-90 sync", 0: "-5000 sync" });
      await db.insert(s.accountBalanceSnapshots).values([a, b1, b2].map((x) => ({ accountId: x.id, snapshotDate: day(1), balanceCents: -5_000, source: "cron" as const })));
      for (const i of order) await ok(A.unmergeAccountAction({ accountId: [a, b1, b2][i].id }));
      const [own, ...feeds] = await all();
      assert.deepEqual(own, before[0], `taken out in the order ${order}`);
      assert.deepEqual(feeds, before.slice(1).map((f) => ({ ...f, 1: "-5000 cron" })), "the feeds keep theirs");
      const left = await db.select({ metadata: s.accounts.metadata }).from(s.accounts).where(eq(s.accounts.householdId, house.id));
      assert.ok(left.every((r) => !("merged" in r.metadata!)));
    }
  });

  scenario("once a connection is removed, what only it had listed so far is known when the other one lists it", async () => {
    const { dropLeftPending } = load("@/lib/finance/merge") as typeof import("@/lib/finance/merge");
    for (const removeShown of [true, false]) {
      const fast = await account({ provider: "demo", accountClass: "credit_card", cents: -1 });
      const slow = await account({ provider: "demo", accountClass: "credit_card", cents: -1 });
      const old = bank("old", -1_000, { date: day(-9) });
      await sync(fast, [old]);
      await sync(slow, [old]);
      await ok(A.mergeAccountsAction(removeShown ? { keepId: fast.id, mergeIds: [slow.id] } : { keepId: slow.id, mergeIds: [fast.id] }));
      await sync(fast, [old, bank("n", -2_500), bank("p1", -3_300, { pending: true }), bank("p2", -4_400, { pending: true, date: day(-3) }), bank("p3", -5_500, { pending: true, date: day(-20) })]);
      await ok(C.deleteConnectionAction({ connectionId: fast.connectionId! }));
      const listed = async () => (await rowsOf(slow)).map((r) => `${r.amountCents} ${r.status}`).sort();
      const later = [old, bank("s1", -2_500), bank("s2", -3_300), bank("s3", -7_700)];
      await sync(slow, later);
      await sync(slow, later);
      const all = ["-1000 posted", "-2500 posted", "-3300 posted", "-4400 pending", "-5500 pending", "-7700 posted"];
      assert.deepEqual(await listed(), all, `the ${removeShown ? "shown" : "hidden"} one removed`);
      assert.equal(await dropLeftPending(db), 1);
      assert.deepEqual(await listed(), all.filter((r) => r !== "-5500 pending"), "a charge nobody lists goes once it can't post any more");
    }
  });

  const newestImport = async (a: Account) =>
    (await db.select().from(s.importBatches).where(eq(s.importBatches.accountId, a.id))).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())[0].id;
  scenario("a balance file with a day typed over since can be undone, and that day stays", async () => {
    for (const accountClass of ["checking", "investment"] as const) {
      const a = await account({ accountClass });
      await ok(I.commitBalancesImportAction({ accountId: a.id, rows: [-2, -1, 0].map((n) => ({ date: day(n), balanceCents: 90_000 + n })), mode: "replace", fileName: "b.csv", totalRows: 3 }));
      await ok(A.updateManualBalanceAction({ accountId: a.id, balance: "1000.00" }));
      await ok(I.undoImportAction({ id: await newestImport(a) }));
      assert.deepEqual(await balancesOf(a), { current: 100_000, 0: "100000 manual" }, accountClass);
    }
  });

  scenario("undoing a statement on a bank's account leaves a newer file's correction, never an older file's balance", async () => {
    const a = await account({ provider: "demo", cents: 100 });
    const file = async (cents: number, extra: number) => {
      await ok(I.commitBalancesImportAction({ accountId: a.id, rows: [{ date: day(-20), balanceCents: cents }, { date: day(extra), balanceCents: 1 }], mode: "replace", fileName: "b.csv", totalRows: 2 }));
      return newestImport(a);
    };
    const statement = await ok(I.commitTransactionsImportAction({ importId: randomUUID(), fileName: "s.pdf", totalRows: 0, rows: [], statement: { accountId: a.id, opening: null, closing: { date: day(-20), balanceCents: 130_000 } } }));
    await file(130_000, -40);
    const newer = await file(222_222, -39);
    await ok(I.undoImportAction({ id: statement.batchId }));
    assert.equal((await balancesOf(a))[-20], "222222 import");
    await ok(I.undoImportAction({ id: newer }));
    assert.equal((await balancesOf(a))[-20], "130000 import");
  });

  scenario("a balance file knows of a nightly copy that an emailed balance took the place of", async () => {
    const a = await account({ accountClass: "credit_card", cents: -5_000 });
    const lamp = { accountId: a.id, date: day(-9), amount: "10.00", direction: "out" as const, payee: "Lamp", categoryId: null, notes: null };
    const { id } = await ok(M.addTransactionAction({ ...lamp, entryId: randomUUID() }));
    await night(-7);
    await ok(I.commitBalancesImportAction({ accountId: a.id, rows: [{ date: day(-7), balanceCents: -6_000 }, { date: day(-20), balanceCents: -333 }], mode: "keep", fileName: "b.csv", totalRows: 2 }));
    await emailed(a, -7, -7_842);
    await ok(M.updateManualTransactionAction({ ...lamp, amount: "30.00", id }));
    assert.equal((await balancesOf(a)).current, -7_842, "the statement counted it, whatever it was typed as");
    await ok(M.deleteManualTransactionAction({ id }));
    assert.deepEqual(await balancesOf(a), { current: -7_842, "-20": "-333 import", "-7": "-7842 email" });
  });

  scenario("one found bill two people track at once is tracked once", async (ann) => {
    const Rec = load("@/lib/actions/recurring") as typeof import("@/lib/actions/recurring");
    const ben = await person("Ben");
    const joint = await account({ provider: "demo", shared: [[ben, "editor"]] });
    await sync(joint, [1, 2, 3, 4, 5].map((n) => bank(`g${n}`, -4_500, { date: day(-30 * n + 5), description: "Harbor Gym" })));
    const [{ merchantKey }] = await rowsOf(joint);
    const track = () => Rec.trackSubscriptionAction({ accountId: joint.id, merchantKey: merchantKey! });
    const pressed = await Promise.all([track(), track(), Rec.keepSubscriptionAction({ accountId: joint.id, merchantKey: merchantKey! })]);
    assert.ok(pressed.some((r) => r.ok));
    for (const r of pressed) if (!r.ok) assert.match(r.error, /no longer detected/);
    const series = await db.select().from(s.recurringSeries).where(eq(s.recurringSeries.accountId, joint.id));
    assert.equal(series.length, 1);
    assert.ok(series[0].isSubscription && (!pressed[2].ok || series[0].reviewedAt));
    await refused(track(), /no longer detected/);
    assert.equal(ann.role, "owner");
  });

  scenario("pages name another's personal category only where one is on something shown", async (ann) => {
    const { getTransactionsPageData } = load("@/lib/data/transactions") as typeof import("@/lib/data/transactions");
    const { createPersonalCategories } = load("@/lib/finance/default-categories") as typeof import("@/lib/finance/default-categories");
    const ben = await person("Ben");
    await db.transaction((tx) => createPersonalCategories(tx, house.id, { id: ben.id, displayName: "Ben" }, 100));
    const his = await db.select().from(s.categories).where(eq(s.categories.ownerUserId, ben.id));
    assert.ok(his.length > 1);
    const joint = await account({ provider: "demo", shared: [[ben, "editor"]] });
    await sync(joint, [bank("1", -4_500)]);
    const labels = async () => Object.entries((await getTransactionsPageData(as(ann), "all", { month: day(-5).slice(0, 7) })).categoryLabels).filter(([id]) => his.some((c) => c.id === id));
    assert.deepEqual(await labels(), []);
    await db.update(s.transactions).set({ categoryId: his[0].id }).where(eq(s.transactions.accountId, joint.id));
    assert.deepEqual(await labels(), [[his[0].id, "Ben's personal"]]);
  });
});
