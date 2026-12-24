import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AccountPosition, Balance, BrokerageAuthorization, ConnectionAccount } from "snaptrade-typescript-sdk";
import { accountClassOf, syncSnaptradeWith, type PositionsPage, type SnapFacade } from "@/lib/providers/snaptrade";

/*
 * The SnapTrade sync against a stub API (synthetic accounts and prices). Positions come back priced
 * on this sync while `net_value` lags a day: the balance follows the positions.
 */

const POSITIONS_AS_OF = "2026-12-07T15:30:00Z";
const NET_VALUE_AS_OF = "2026-12-06T05:00:00Z";

function account(id: string, netValue: string | null): ConnectionAccount {
  return {
    id,
    kind: "investment",
    connection_id: "auth-1",
    display_name: `Brokerage ${id}`,
    masked_account_number: "1234",
    raw_type: "Individual",
    net_value: netValue === null ? null : { amount: netValue, currency: "USD" },
    sync_status: { balances: NET_VALUE_AS_OF },
  } as unknown as ConnectionAccount;
}

function position(symbol: string, units: string, price: string, kind = "etf"): AccountPosition {
  return { instrument: { kind, symbol, id: `ins-${symbol}`, description: symbol, currency: "USD" }, units, price, currency: "USD" } as unknown as AccountPosition;
}

function stub(accounts: ConnectionAccount[], positions: Record<string, AccountPosition[]>, cash: Record<string, string>): SnapFacade {
  return {
    listAccounts: async () => accounts,
    listConnections: async () => [{ id: "auth-1", brokerage: { display_name: "Test Brokerage" } } as unknown as BrokerageAuthorization],
    positions: async (id): Promise<PositionsPage> => ({ results: positions[id] ?? [], asOf: POSITIONS_AS_OF }),
    balances: async (id) => (cash[id] ? [{ cash: cash[id], currency: { code: "USD" } } as unknown as Balance] : []),
    transactions: async () => ({ data: [], total: 0 }),
    portalLink: async () => undefined,
  };
}

const options = { trigger: "manual" as const, today: "2026-12-07" };

/** What the sync asked for and stored about one account's transactions. */
async function windowOf(o: {
  stored?: string | null;
  known?: boolean;
  fullResync?: boolean;
  fails?: boolean;
  disabled?: boolean;
  status?: { initial_sync_completed?: boolean; last_successful_sync?: string | null };
}) {
  const a = { ...account("t", "100.00"), sync_status: { balances: NET_VALUE_AS_OF, transactions: o.status } } as unknown as ConnectionAccount;
  const asked: string[] = [];
  const api: SnapFacade = {
    ...stub([a], {}, {}),
    listConnections: async () => [{ id: "auth-1", disabled: !!o.disabled, brokerage: { display_name: "Test Brokerage" } } as unknown as BrokerageAuthorization],
    transactions: async (_id, start) => {
      asked.push(start);
      if (o.fails) throw new Error("timeout");
      return { data: [], total: 0 };
    },
  };
  const known = { externalId: "t", accountClass: "investment" as const, currentBalanceCents: 0, name: "t", metadata: o.stored ? { transactionsThrough: o.stored } : {}, pendingSince: null };
  const r = await syncSnaptradeWith(
    api,
    { lastSuccessAt: new Date("2026-12-06T12:00:00Z"), timezone: "UTC", knownAccounts: o.known === false ? [] : [known] },
    { ...options, fullResync: o.fullResync },
  );
  return { from: asked[0], through: r.accounts[0].metadata?.transactionsThrough };
}

describe("snaptrade transaction windows", () => {
  test("a healthy account: a week before the last sync, complete to today", async () => {
    assert.deepEqual(await windowOf({}), { from: "2026-11-29", through: "2026-12-07" });
    assert.deepEqual(await windowOf({ stored: "2026-12-06" }), { from: "2026-11-29", through: "2026-12-07" });
  });

  test("transactions that keep failing hold their place however often the connection syncs", async () => {
    assert.deepEqual(await windowOf({ fails: true }), { from: "2026-11-29", through: "2026-12-06" }, "the first failure");
    assert.deepEqual(await windowOf({ fails: true, stored: "2026-11-10" }), { from: "2026-11-03", through: "2026-11-10" }, "weeks later");
    assert.deepEqual(await windowOf({ stored: "2026-11-10" }), { from: "2026-11-03", through: "2026-12-07" }, "working again: from where it stopped");
  });

  test("a disconnected brokerage answers with old rows: complete only to its last read", async () => {
    assert.deepEqual(await windowOf({ disabled: true, status: { last_successful_sync: "2026-11-15" } }), { from: "2026-11-29", through: "2026-11-15" });
    assert.deepEqual(await windowOf({ disabled: true, stored: "2026-11-15" }), { from: "2026-11-08", through: "2026-11-15" }, "no date from SnapTrade");
  });

  test("an account new to the connection, or a history still loading, gets the year", async () => {
    assert.deepEqual(await windowOf({ known: false }), { from: "2025-12-07", through: "2026-12-07" });
    const loading = await windowOf({ known: false, status: { initial_sync_completed: false, last_successful_sync: "2026-12-07" } });
    assert.deepEqual(loading, { from: "2025-12-07", through: "2025-12-14" });
    assert.equal((await windowOf({ stored: loading.through as string })).from, "2025-12-07", "asked again until it has loaded");
  });

  test("every page is read, and a download cut short isn't taken for complete", async () => {
    const sent = async (total: number | null, page: (offset: number) => number) => {
      const row = (n: number) => ({ transaction_id: String(n), date: "2026-12-05", amount: "-1.00", type: "FEE" });
      const api: SnapFacade = {
        ...stub([account("t", "100.00")], {}, {}),
        transactions: async (_id, _from, _to, offset) => ({ total, data: Array.from({ length: page(offset) }, (_, i) => row(offset + i)) as never }),
      };
      const r = await syncSnaptradeWith(api, { lastSuccessAt: new Date("2026-12-06T12:00:00Z"), timezone: "UTC" }, options);
      return [r.transactions.length, r.accounts[0].metadata?.transactionsThrough, r.warnings.filter((w) => /sent only/.test(w)).length];
    };
    assert.deepEqual(await sent(20_001, (at) => Math.min(1000, 20_001 - at)), [20_001, "2026-12-07", 0]);
    assert.deepEqual(await sent(250, (at) => Math.min(100, 250 - at)), [250, "2026-12-07", 0], "shorter pages than asked for");
    assert.deepEqual(await sent(null, (at) => (at ? 5 : 1000)), [1005, "2026-12-07", 0], "no count: a short page ends it");
    assert.deepEqual(await sent(250, (at) => (at ? 0 : 100)), [100, "2026-12-06", 1], "it stopped early");
  });

  test("a full resync asks for the year whatever was stored", async () => {
    assert.deepEqual(await windowOf({ fullResync: true, stored: "2026-12-06" }), { from: "2025-12-07", through: "2026-12-07" });
  });
});

describe("snaptrade sync balance", () => {
  test("a net value a day behind gives way to the fresh positions, timed by them", async () => {
    // Fund 98.00 × 100 = 9,800 + cash 300 = 10,100 today; net_value still says yesterday's 10,000.
    const r = await syncSnaptradeWith(stub([account("a", "10000.00")], { a: [position("VTI", "100", "98.00")] }, { a: "300.00" }), { lastSuccessAt: null }, options);
    const a = r.accounts[0];
    assert.equal(a.currentBalanceCents, 1_010_000);
    assert.equal(a.balanceAsOf, new Date(POSITIONS_AS_OF).toISOString());
    assert.equal(r.holdings.reduce((s, h) => s + h.marketValueCents, 0), 1_010_000);
  });

  test("a futures position left out keeps SnapTrade's own total", async () => {
    const r = await syncSnaptradeWith(
      stub([account("b", "10000.00")], { b: [position("VTI", "100", "98.00"), position("ESZ6", "1", "6000.00", "future")] }, { b: "300.00" }),
      { lastSuccessAt: null },
      options,
    );
    assert.equal(r.accounts[0].currentBalanceCents, 1_000_000);
    assert.equal(r.accounts[0].balanceAsOf, new Date(NET_VALUE_AS_OF).toISOString());
    assert.ok(r.warnings.some((w) => /futures or CFD/.test(w)));
  });

  test("an empty positions list doesn't zero the account", async () => {
    const r = await syncSnaptradeWith(stub([account("c", "10000.00")], { c: [] }, {}), { lastSuccessAt: null }, options);
    assert.equal(r.accounts[0].currentBalanceCents, 1_000_000);
  });

  test("no net value yet: the positions, else a warning", async () => {
    const r = await syncSnaptradeWith(stub([account("d", null)], { d: [position("BND", "10", "72.50")] }, {}), { lastSuccessAt: null }, options);
    assert.equal(r.accounts[0].currentBalanceCents, 72_500);
    const failing: SnapFacade = { ...stub([account("e", null)], {}, {}), positions: async () => Promise.reject(new Error("boom")) };
    const r2 = await syncSnaptradeWith(failing, { lastSuccessAt: null }, options);
    assert.equal(r2.accounts[0].currentBalanceCents, null, "not said, never $0");
    assert.equal(r2.accounts[0].currency, "");
    assert.ok(r2.warnings.some((w) => /no balance for this account now, so the last known one stays/.test(w)));
  });
});

describe("which SnapTrade accounts are for retirement", () => {
  const classOf = (display_name: string, raw_type = "") => accountClassOf({ kind: "investment", raw_type, display_name } as Parameters<typeof accountClassOf>[0]);
  test("goes by whole words and type codes", () => {
    for (const name of ["Roth IRA", "Rollover IRA (x1234)", "Acme 401(k)", "Acme 401k", "403(b) plan", "457b", "HSA", "SEP-IRA", "Pension", "Retirement", "TFSA", "RRSP"])
      assert.equal(classOf(name), "retirement", name);
    for (const code of ["ROTH_IRA", "TRADITIONAL_IRA", "RothIRA", "SEPIRA", "LIRA", "SIMPLE", "SIMPLE_IRA"]) assert.equal(classOf("Account 1", code), "retirement", code);
  });
  test("not by letters inside other words", () => {
    for (const name of ["Admiral shares", "Brothers joint", "Simple Investing", "September fund", "Miracle", "Individual"]) assert.equal(classOf(name), "investment", name);
  });
});
