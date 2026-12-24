import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { toEpochSeconds } from "@/lib/dates";
import { SIMPLEFIN_DAILY_LIMIT, simplefinAdapter } from "@/lib/providers/simplefin";
import { ProviderError, type ConnectionContext, type SyncResult } from "@/lib/providers/types";

/*
 * The SimpleFIN sync against a stubbed fetch (synthetic accounts). One connection carries several banks: a bank whose
 * link was broken keeps its old balance date while the others sync, and its missed weeks must come in once it works.
 */

const TODAY = "2026-12-20";
const FLOOR = "2026-09-23"; // 88 days back
const ROUTINE = "2026-12-12"; // last success (Dec 19) less 7
const at = (d: string) => toEpochSeconds(d) + 12 * 3600;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const tx = (id: string, day: string) => ({ id, posted: at(day), amount: "-10.00", description: `Shop ${id}` });
const LEDGER = [tx("nov", "2026-11-20"), tx("dec", "2026-12-18")];

interface Setup {
  /** Balance dates stored by the last sync, by account (absent = not known yet). */
  stored: Record<string, string | null>;
  /** Balance dates SimpleFIN reports now. */
  now: Record<string, string>;
  usedToday?: number;
  lastSuccessAt?: Date | null;
  fullResync?: boolean;
  /** The nth request (from 1) that fails. */
  failRequest?: number;
}

const context = (s: Pick<Setup, "stored" | "usedToday" | "lastSuccessAt">) =>
  ({
    timezone: "UTC",
    credentials: { accessUrl: "https://user:pass@beta-bridge.simplefin.org/x" },
    providerConfig: null,
    lastSuccessAt: s.lastSuccessAt === undefined ? new Date("2026-12-19T12:00:00Z") : s.lastSuccessAt,
    settings: {},
    metadata: {},
    rateLimit: { date: TODAY, count: s.usedToday ?? 0 },
    knownAccounts: Object.entries(s.stored).map(([externalId, day]) => ({
      externalId,
      accountClass: "checking",
      currentBalanceCents: 0,
      name: externalId,
      metadata: day ? { balanceDate: at(day) } : {},
    })),
  }) as unknown as ConnectionContext<{ accessUrl: string }, null>;

async function sync(s: Setup) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const from = Number(new URL(String(input)).searchParams.get("start-date"));
    asked.push(new Date(from * 1000).toISOString().slice(0, 10));
    if (asked.length === s.failRequest) return new Response("busy", { status: 503 });
    return Response.json({
      errors: [],
      accounts: Object.entries(s.now).map(([id, day]) => ({
        id,
        name: `Checking ${id}`,
        balance: "100.00",
        "balance-date": at(day),
        transactions: LEDGER.filter((t) => t.posted >= from).map((t) => ({ ...t, id: `${id}-${t.id}` })),
      })),
    });
  }) as typeof fetch;

  const result = await simplefinAdapter.syncConnection(context(s), { trigger: "scheduled", today: TODAY, fullResync: s.fullResync });
  return {
    asked,
    result,
    rows: result.transactions.map((t) => t.externalId).sort(),
    through: Object.fromEntries(result.accounts.map((a) => [a.externalId, a.metadata?.balanceDate])),
  };
}

describe("simplefin windows", () => {
  test("a routine sync asks once, a week before the last one", async () => {
    const r = await sync({ stored: { a: "2026-12-19", b: "2026-12-16" }, now: { a: "2026-12-20", b: "2026-12-20" } });
    assert.deepEqual(r.asked, [ROUTINE]);
    assert.equal(r.result.requestsUsed, 1);
  });

  test("while a bank's link is broken nothing more is asked for", async () => {
    const r = await sync({ stored: { a: "2026-12-19", b: "2026-11-10" }, now: { a: "2026-12-20", b: "2026-11-10" } });
    assert.deepEqual(r.asked, [ROUTINE]);
    assert.equal(r.through.b, at("2026-11-10"), "its date stays, whatever the connection's last sync");
  });

  test("once it works again the weeks it missed come in", async () => {
    const r = await sync({ stored: { a: "2026-12-19", b: "2026-11-10" }, now: { a: "2026-12-20", b: "2026-12-20" } });
    assert.deepEqual(r.asked, [ROUTINE, "2026-11-03"]);
    assert.deepEqual(r.rows, ["a-dec", "a-nov", "b-dec", "b-nov"], "each row once");
    assert.equal(r.result.requestsUsed, 2);
    assert.equal(r.through.b, at("2026-12-20"));
    assert.deepEqual(r.result.warnings, []);
  });

  test("a gap older than SimpleFIN keeps starts at its limit", async () => {
    const r = await sync({ stored: { a: "2026-01-05" }, now: { a: "2026-12-20" } });
    assert.deepEqual(r.asked, [ROUTINE, FLOOR]);
  });

  test("a bank added to the connection later gets its whole history", async () => {
    const r = await sync({ stored: { a: "2026-12-19" }, now: { a: "2026-12-20", c: "2026-12-20" } });
    assert.deepEqual(r.asked, [ROUTINE, FLOOR]);
    assert.ok(r.rows.includes("c-nov"));
  });

  test("the second request failing keeps the sync, and the account's place for the next one", async () => {
    const r = await sync({ stored: { a: "2026-12-19", b: "2026-11-10" }, now: { a: "2026-12-20", b: "2026-12-20", c: "2026-12-20" }, failRequest: 2 });
    assert.deepEqual(r.rows, ["a-dec", "b-dec", "c-dec"]);
    assert.equal(r.result.requestsUsed, 2);
    assert.equal(r.through.a, at("2026-12-20"));
    assert.equal(r.through.b, at("2026-11-10"));
    assert.equal(r.through.c, toEpochSeconds(FLOOR));
    assert.match(r.result.warnings[0], /^2 accounts may miss older transactions/);
  });

  test("the day's last request isn't followed by one over the limit", async () => {
    const r = await sync({ stored: { b: "2026-11-10" }, now: { b: "2026-12-20" }, usedToday: SIMPLEFIN_DAILY_LIMIT - 1 });
    assert.deepEqual(r.asked, [ROUTINE]);
    assert.equal(r.result.requestsUsed, 1);
    assert.equal(r.through.b, at("2026-11-10"));
  });

  test("a first sync and a full resync ask once, for everything", async () => {
    assert.deepEqual((await sync({ stored: {}, now: { a: "2026-12-20" }, lastSuccessAt: null })).asked, [FLOOR]);
    assert.deepEqual((await sync({ stored: { a: "2026-11-10" }, now: { a: "2026-12-20" }, fullResync: true })).asked, [FLOOR]);
  });

  test("a charge stored as pending: asked for back to its day, and gone only when its bank answered anew", async () => {
    const pending = (since: string | null, stored: string | null, now: string | undefined, more: object = {}) => {
      const asked: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request) => {
        asked.push(new Date(Number(new URL(String(input)).searchParams.get("start-date")) * 1000).toISOString().slice(0, 10));
        return Response.json({ errors: [], accounts: [{ id: "a", name: "Card a", balance: "-5.00", "balance-date": now && at(now), transactions: [], ...more }, { id: "b", name: "Checking b", balance: "5.00", "balance-date": at(TODAY) }] });
      }) as typeof fetch;
      const ctx = context({ stored: { a: stored, b: "2026-12-19" } });
      ctx.knownAccounts[0].pendingSince = since;
      return simplefinAdapter.syncConnection(ctx, { trigger: "scheduled", today: TODAY }).then((r) => ({ asked, listed: r.pendingListedFor }));
    };
    assert.deepEqual(await pending(null, "2026-12-19", TODAY), { asked: [ROUTINE], listed: [] });
    assert.deepEqual(await pending("2026-12-18", "2026-12-19", TODAY), { asked: [ROUTINE], listed: ["a"] });
    assert.deepEqual(await pending("2026-12-04", "2026-12-19", TODAY), { asked: ["2026-12-03"], listed: ["a"] });
    assert.deepEqual(await pending("2026-01-04", "2026-12-19", TODAY), { asked: [FLOOR], listed: ["a"] }, "older than anything it lists");
    assert.deepEqual((await pending("2026-12-18", "2026-12-19", "2026-12-19")).listed, [], "a broken link repeats old data");
    assert.deepEqual((await pending("2026-12-18", "2026-12-19", undefined)).listed, []);
    assert.deepEqual((await pending("2026-12-18", null, undefined)).listed, ["a"], "a bank that never says when");
    assert.deepEqual((await pending("2026-12-18", "2026-12-19", TODAY, { transactions: [{ ...tx("x", "2026-12-18"), amount: "N/A" }] })).listed, [], "the unread row could be it");
  });

  test("an account whose date was never stored is left to the routine window", async () => {
    assert.deepEqual((await sync({ stored: { a: null }, now: { a: "2026-12-20" } })).asked, [ROUTINE]);
  });

  test("a failing first request still fails the sync, counted", async () => {
    await assert.rejects(sync({ stored: { a: "2026-12-19" }, now: { a: "2026-12-20" }, failRequest: 1 }), (e) => e instanceof ProviderError && e.requestsUsed === 1);
  });
});

describe("simplefin: something that can't be read", () => {
  const good = { id: "good", name: "Checking", balance: "100.00", "balance-date": at("2026-12-20"), transactions: [tx("g1", "2026-12-18")] };
  const stored = { good: "2026-12-19", bad: "2026-12-19" };
  /** One sync of these accounts, whatever is wrong with them; `asked` = where each request starts. */
  async function read(accounts: unknown[], known: Record<string, string | null> = stored, extra: object = {}): Promise<SyncResult & { asked: string[] }> {
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(new Date(Number(new URL(String(input)).searchParams.get("start-date")) * 1000).toISOString().slice(0, 10));
      return Response.json({ errors: [], accounts, ...extra });
    }) as typeof fetch;
    return { ...(await simplefinAdapter.syncConnection(context({ stored: known }), { trigger: "scheduled", today: TODAY })), asked };
  }
  const ids = (r: SyncResult) => ({ accounts: r.accounts.map((a) => a.externalId), rows: r.transactions.map((t) => t.externalId) });
  const bad = (over: object) => ({ id: "bad", name: "Card", balance: "-50.00", "balance-date": at("2026-12-20"), transactions: [], ...over });

  for (const amount of ["N/A", "", "1,2,3", null, undefined, {}, "99999999999999999999"]) {
    test(`a transaction whose amount is ${JSON.stringify(amount)} is left out, and only that one`, async () => {
      const r = await read([bad({ transactions: [{ ...tx("b1", "2026-12-17"), amount }, tx("b2", "2026-12-18")] }), good]);
      assert.deepEqual(ids(r), { accounts: ["bad", "good"], rows: ["b2", "g1"] });
      assert.equal(r.accounts[0].currentBalanceCents, -5000);
      assert.equal(r.warnings.length, 1);
      assert.match(r.warnings[0], /^Card: 1 transaction left out .*\(Dec 17, Shop b1, amount /);
    });
  }

  test("so is one with a date in milliseconds, or without an id", async () => {
    const r = await read([bad({ transactions: [{ ...tx("b1", "2026-12-17"), posted: at("2026-12-17") * 1000 }, { posted: at("2026-12-17"), amount: "1.00" }, tx("b2", "2026-12-18")] }), good]);
    assert.deepEqual(ids(r).rows, ["b2", "g1"]);
    assert.match(r.warnings[0], /^Card: 2 transactions left out .*Shop b1, date "\d+"; Dec 17, details missing\)/);
  });

  test("a missing description, note or flag costs nothing", async () => {
    const r = await read([bad({ currency: null, org: null, transactions: [{ ...tx("b1", "2026-12-17"), description: null, payee: "Corner Shop", memo: 5, pending: null, transacted_at: "?" }] }), good]);
    assert.deepEqual(r.transactions[0], {
      externalId: "b1", accountExternalId: "bad", date: "2026-12-17", authorizedDate: null, amountCents: -1000, currency: "USD",
      description: "Corner Shop", merchantName: "Corner Shop", pending: false, raw: r.transactions[0].raw,
    });
    assert.deepEqual(r.warnings, []);
  });

  test("a left-out transaction keeps the account's place, so it is asked for again", async () => {
    const accounts = [bad({ transactions: [{ ...tx("b1", "2026-12-17"), amount: "N/A" }] }), good];
    const first = await read(accounts);
    assert.equal(first.accounts[0].metadata?.balanceDate, at("2026-12-19"), "where it was before");
    assert.equal(first.accounts[1].metadata?.balanceDate, at("2026-12-20"));
    // Weeks later the routine window no longer reaches it: a second request does.
    const later = await read(accounts, { good: "2026-12-19", bad: "2026-12-01" });
    assert.deepEqual(later.asked, [ROUTINE, "2026-11-24"]);
    assert.equal(later.accounts[0].metadata?.balanceDate, at("2026-12-01"), "never further back");
    const fixed = await read([bad({ transactions: [tx("b1", "2026-12-17")] }), good], { good: "2026-12-19", bad: "2026-12-01" });
    assert.deepEqual(ids(fixed).rows, ["b1", "g1"]);
    assert.equal(fixed.accounts[0].metadata?.balanceDate, at("2026-12-20"));
    assert.equal((await read(accounts, { good: "2026-12-19" })).accounts[0].metadata?.balanceDate, toEpochSeconds(FLOOR), "a new account");
  });

  test("a balance without its date keeps the account's place, so nothing before it is taken for complete", async () => {
    const undated = bad({ "balance-date": undefined });
    assert.equal((await read([undated, good], { good: "2026-12-19", bad: "2026-12-01" })).accounts[0].metadata?.balanceDate, at("2026-12-01"));
    assert.equal((await read([undated, good], { good: "2026-12-19" })).accounts[0].metadata?.balanceDate, null, "never known");
    // With its date back, the weeks between are asked for.
    const back = await read([bad({ transactions: [tx("b1", "2026-12-17")] }), good], { good: "2026-12-19", bad: "2026-12-01" });
    assert.deepEqual(back.asked, [ROUTINE, "2026-11-24"]);
  });

  for (const balance of ["N/A", "", null, undefined]) {
    test(`an account whose balance is ${JSON.stringify(balance)} stays as it was, the others sync`, async () => {
      const r = await read([bad({ balance, transactions: [tx("b1", "2026-12-17")] }), good]);
      assert.deepEqual(ids(r), { accounts: ["good"], rows: ["g1"] }, "its rows wait too: they belong with the new balance");
      assert.match(r.warnings[0], /^Card: its balance can't be read \(.*\), so it wasn't updated/);
    });
  }

  test("an account that makes no sense at all doesn't stop the others", async () => {
    const r = await read([null, "?", bad({ transactions: "none" }), good]);
    assert.deepEqual(ids(r).accounts, ["good"]);
    assert.equal(r.warnings.length, 3);
    assert.match(r.warnings[2], /^Card: what SimpleFIN sent for it can't be read/);
  });

  test("an available balance or a balance date that can't be read is only left empty", async () => {
    const r = await read([bad({ "available-balance": "N/A", "balance-date": at("2026-12-20") * 1000 }), good]);
    assert.equal(r.accounts[0].availableBalanceCents, null);
    assert.equal(r.accounts[0].balanceAsOf, null);
    assert.deepEqual(r.warnings, []);
  });

  test("holdings with one that can't be read stay as they are", async () => {
    const fund = { id: "h1", symbol: "VTI", shares: "2", market_value: "600.00" };
    const mixed = await read([bad({ holdings: [fund, { symbol: 7 }] }), good]);
    assert.deepEqual([mixed.holdings, mixed.holdingsAuthoritativeFor], [[], []], "not removed either");
    assert.match(mixed.warnings[0], /^Card: its holdings can't be read/);
    const huge = await read([bad({ holdings: [fund, { ...fund, symbol: "BND", market_value: "99999999999999999999" }] }), good]);
    assert.deepEqual([huge.holdings, huge.holdingsAuthoritativeFor, huge.accounts.length], [[], [], 2]);
    const fine = await read([bad({ holdings: [{ ...fund, id: null }] }), good]);
    assert.deepEqual([fine.holdings.length, fine.holdingsAuthoritativeFor, fine.warnings], [1, ["bad"], []]);
  });

  test("SimpleFIN's own notes come after, and a blank one breaks nothing", async () => {
    const r = await read([bad({ balance: "N/A" }), good], stored, { errors: ["Bank X needs a new sign-in"], errlist: [{ code: null, msg: "Slow" }], connections: null });
    assert.match(r.warnings[0], /^Card: /);
    assert.deepEqual(r.warnings.slice(1), ["Bank X needs a new sign-in", "Slow"]);
  });

  test("nothing readable at all is still a failed sync", async () => {
    await assert.rejects(read([bad({ balance: "N/A" }), { id: 5 }]), (e) => e instanceof ProviderError && e.requestsUsed === 1);
  });
});
