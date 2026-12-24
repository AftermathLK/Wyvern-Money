import { createHash } from "node:crypto";
import {
  Snaptrade,
  SnaptradeAuth,
  type AccountPosition,
  type Activity,
  type Balance,
  type BrokerageAuthorization,
  type ConnectionAccount,
} from "snaptrade-typescript-sdk";
import { z } from "zod";
import type { AccountClass, SecurityType } from "@/lib/db/schema/enums";
import { addDays, isISODate, isoDateOf } from "@/lib/dates";
import {
  centsToDecimalString,
  currencyCode,
  decimalToCents,
  multiplyDecimal6,
  quantityTimesPriceToCents,
  sumCents,
  toDecimal6,
} from "@/lib/money";
import {
  ProviderError,
  type ConnectionContext,
  type NormalizedAccount,
  type NormalizedHolding,
  type NormalizedTransaction,
  type ProviderAdapter,
  type SyncOptions,
  type SyncResult,
  type ValidationResult,
} from "../types";
import { snaptradeBalanceCents } from "./balance";

/*
 * SnapTrade's current account API (SDK 13.4). The older endpoints this adapter used return
 * 410 Gone for newer SnapTrade customers: `GET /accounts` (signed up after 2026-12-01) and
 * `GET /accounts/{id}/holdings` (after 2026-05-11). Their replacements:
 *   accounts      listAllUserAccounts   kind-discriminated: investment, deposit, line_of_credit, mortgage, annuity
 *   positions     getAllAccountPositions + getUserAccountBalance (cash)
 *   transactions  getAccountTransactions (replaces the deprecated activities endpoint)
 * Institution names come from the connections list (accounts only carry an institution id).
 */

export const snaptradeConfigSchema = z.object({
  clientId: z.string().trim().min(1, "Client ID is required"),
  consumerKey: z.string().trim().min(1, "Consumer key is required"),
});
export type SnaptradeConfig = z.infer<typeof snaptradeConfigSchema>;

/**
 * Personal API key mode needs no per-user secret. When userId + userSecret are supplied
 * (registered SnapTrade user), requests are made on behalf of that user.
 */
export const snaptradeCredentialsSchema = z.object({
  userId: z.string().trim().optional(),
  userSecret: z.string().trim().optional(),
});
export type SnaptradeCredentials = z.infer<typeof snaptradeCredentialsSchema>;

const TX_PAGE = 1000;
/** Far more than a year of trading; it only ends a download that never does. */
const TX_MAX_PAGES = 100;
/** How far before the last complete day a routine sync asks again (rows that post late). */
const TX_OVERLAP_DAYS = 7;

export interface PositionsPage {
  results: AccountPosition[];
  asOf: string | null;
}
export interface TransactionsPage {
  data: Activity[];
  total: number | null;
}

export interface SnapFacade {
  listAccounts(): Promise<ConnectionAccount[]>;
  listConnections(): Promise<BrokerageAuthorization[]>;
  positions(accountId: string): Promise<PositionsPage>;
  balances(accountId: string): Promise<Balance[]>;
  transactions(accountId: string, startDate: string, endDate: string, offset: number): Promise<TransactionsPage>;
  portalLink(): Promise<string | undefined>;
}

function redirectOf(data: object): string | undefined {
  return "redirectURI" in data && typeof data.redirectURI === "string" ? data.redirectURI : undefined;
}

function facade(config: SnaptradeConfig, creds: SnaptradeCredentials): SnapFacade {
  if (creds.userId && creds.userSecret) {
    const client = new Snaptrade({ auth: SnaptradeAuth.commercialApiKey(config) });
    const u = { userId: creds.userId, userSecret: creds.userSecret };
    const info = client.accountInformation;
    return {
      listAccounts: async () => (await info.listAllUserAccounts(u)).data.results ?? [],
      listConnections: async () => (await client.connections.listBrokerageAuthorizations(u)).data,
      positions: async (accountId) => {
        const d = (await info.getAllAccountPositions({ ...u, accountId })).data;
        return { results: d.results ?? [], asOf: d.data_freshness?.as_of ?? null };
      },
      balances: async (accountId) => (await info.getUserAccountBalance({ ...u, accountId })).data,
      transactions: async (accountId, startDate, endDate, offset) => {
        const d = (await info.getAccountTransactions({ ...u, accountId, startDate, endDate, offset, limit: TX_PAGE })).data;
        return { data: d.data ?? [], total: d.pagination?.total ?? null };
      },
      portalLink: async () => redirectOf((await client.authentication.loginSnapTradeUser(u)).data),
    };
  }
  const client = new Snaptrade({ auth: SnaptradeAuth.personalApiKey(config) });
  const info = client.accountInformation;
  return {
    listAccounts: async () => (await info.listAllUserAccounts()).data.results ?? [],
    listConnections: async () => (await client.connections.listBrokerageAuthorizations()).data,
    positions: async (accountId) => {
      const d = (await info.getAllAccountPositions({ accountId })).data;
      return { results: d.results ?? [], asOf: d.data_freshness?.as_of ?? null };
    },
    balances: async (accountId) => (await info.getUserAccountBalance({ accountId })).data,
    transactions: async (accountId, startDate, endDate, offset) => {
      const d = (await info.getAccountTransactions({ accountId, startDate, endDate, offset, limit: TX_PAGE })).data;
      return { data: d.data ?? [], total: d.pagination?.total ?? null };
    },
    portalLink: async () => redirectOf((await client.authentication.loginSnapTradeUser()).data),
  };
}

/** HTTP status of a failed SnapTrade call, if it got that far. */
function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; response?: { status?: number } };
  return e?.status ?? e?.response?.status;
}

/**
 * A readable ProviderError. The SDK's own message appends every response header, so build the
 * message from the status, the request path (no query: it can carry the user id) and the API's
 * `detail` instead.
 */
function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const e = err as { method?: string; url?: string; responseBody?: unknown; message?: string };
  const status = statusOf(err);
  const body = e.responseBody;
  let detail = "";
  if (typeof body === "string") detail = body;
  else if (body && typeof body === "object") {
    const b = body as { detail?: unknown; message?: unknown };
    detail = typeof b.detail === "string" ? b.detail : typeof b.message === "string" ? b.message : JSON.stringify(body);
  }
  const path = (e.url ?? "").split("?")[0].replace(/^https?:\/\/[^/]+/, "");
  const head = status
    ? `SnapTrade returned ${status}${path ? ` for ${(e.method ?? "GET").toUpperCase()} ${path}` : ""}`
    : (e.message ?? "SnapTrade request failed").split("\n")[0];
  const message = `${head}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
  if (status === 401 || status === 403) return new ProviderError(message, "auth", true);
  if (status === 429) return new ProviderError(message, "rate_limit");
  return new ProviderError(message, status ? "provider" : "network");
}

/** Whole words only ("Admiral" holds "ira", "Brothers" holds "roth"); type codes join theirs with underscores or not at all. */
const RETIREMENT_RE =
  /\b((roth|sep|simple|traditional|rollover|inherited|l)?ira|401k|401\(k\)|403b|403\(b\)|457b?|457\(b\)|roth|rrsp|tfsa|pensions?|retire(ment|d|e)?|hsa|sep)(?![a-z0-9])/;

export function accountClassOf(a: Pick<ConnectionAccount, "kind" | "raw_type" | "display_name">): AccountClass {
  const t = `${a.raw_type ?? ""} ${a.display_name ?? ""}`.toLowerCase().replace(/_/g, " ");
  switch (a.kind) {
    case "investment":
      return RETIREMENT_RE.test(t) || a.raw_type?.toLowerCase() === "simple" ? "retirement" : "investment";
    case "annuity":
      return "retirement";
    case "deposit":
      return /(saving|money market|certificate|\bcd\b)/.test(t) ? "savings" : "checking";
    case "line_of_credit":
      return /(heloc|line of credit|\bloc\b|personal loan)/.test(t) ? "loan" : "credit_card";
    case "mortgage":
      return "loan";
    default:
      return "other_asset";
  }
}

/** "****1234" -> "1234". */
function maskOf(masked: string | null | undefined): string | null {
  return (masked ?? "").replace(/[^0-9A-Za-z]/g, "").slice(-4) || null;
}

/** SnapTrade sync-status stamps look like "2026-12-04 10:00:00.000000+00:00". */
function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value.trim().replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function securityTypeOf(kind: string): SecurityType {
  switch (kind) {
    case "stock":
    case "preferred_stock":
    case "adr":
      return "equity";
    case "etf":
      return "etf";
    case "mutualfund":
    case "cef":
      return "mutual_fund";
    case "bond":
      return "fixed_income";
    case "crypto":
      return "crypto";
    default:
      return "other";
  }
}

/** Kinds whose symbol is a plain ticker the quote refresher may price. */
const TICKER_KINDS = new Set(["stock", "preferred_stock", "adr", "etf", "mutualfund", "cef", "crypto"]);

/**
 * One position as a holding. Options are valued per contract (per-share price × multiplier).
 * Cash positions are folded into the cash holding by the caller; futures and CFDs are left out
 * (their price is a notional, not what the position is worth) and counted for a warning.
 */
function normalizePosition(accountId: string, p: AccountPosition, asOf: string | null): NormalizedHolding | null {
  const ins = p.instrument;
  if (!ins || ins.kind === "cash" || ins.kind === "future" || ins.kind === "future_option" || ins.kind === "cfd") return null;
  if (p.units == null) return null;
  const multiplier = ins.kind === "option" ? ins.multiplier || "100" : "1";
  const quantity = toDecimal6(p.units);
  const price = multiplyDecimal6(p.price ?? "0", multiplier);
  const symbol = ins.symbol?.trim() || null;
  const ticker = TICKER_KINDS.has(ins.kind) ? symbol : null;
  const key = ticker ?? ins.id ?? symbol;
  if (!key) return null;
  const instrumentCurrency = "currency" in ins ? ins.currency : null;
  return {
    accountExternalId: accountId,
    securityKey: key,
    ticker,
    name: ins.description?.trim() || symbol || "Unknown security",
    securityType: p.cash_equivalent ? "cash" : securityTypeOf(ins.kind),
    quantity,
    price,
    marketValueCents: quantityTimesPriceToCents(quantity, price),
    costBasisCents: p.cost_basis != null ? quantityTimesPriceToCents(quantity, multiplyDecimal6(p.cost_basis, multiplier)) : null,
    currency: currencyCode(p.currency ?? instrumentCurrency),
    priceAsOf: isoOrNull(asOf),
    externalId: ins.id ?? null,
    raw: p,
  };
}

/**
 * Positions + balances -> holdings. `Balance.cash` already includes money-market funds that the
 * positions list as `cash_equivalent`, so the cash holding is the balance minus those (each
 * dollar counted once); cash positions not counted in the balance are added to it.
 */
function holdingsFor(accountId: string, page: PositionsPage, balances: Balance[]): { holdings: NormalizedHolding[]; skipped: number } {
  const holdings: NormalizedHolding[] = [];
  const cashEquivalent = new Map<string, number>();
  const looseCash = new Map<string, number>();
  const add = (m: Map<string, number>, code: string, cents: number) => m.set(code, sumCents([m.get(code) ?? 0, cents]));
  let skipped = 0;
  for (const p of page.results) {
    const ins = p.instrument;
    if (ins?.kind === "cash") {
      if (!p.cash_equivalent && p.units != null) {
        add(looseCash, currencyCode(ins.code), quantityTimesPriceToCents(toDecimal6(p.units), p.price ?? "1"));
      }
      continue;
    }
    const h = normalizePosition(accountId, p, page.asOf);
    if (!h) {
      if (ins) skipped++;
      continue;
    }
    holdings.push(h);
    if (p.cash_equivalent) add(cashEquivalent, h.currency, h.marketValueCents);
  }
  const balanceCash = new Map<string, number>();
  for (const b of balances) {
    if (b.cash == null) continue;
    add(balanceCash, currencyCode(b.currency?.code), decimalToCents(b.cash));
  }
  for (const code of new Set([...balanceCash.keys(), ...looseCash.keys()])) {
    const reported = balanceCash.get(code) ?? 0;
    let cents = sumCents([reported, looseCash.get(code) ?? 0, -(cashEquivalent.get(code) ?? 0)]);
    // A positive balance smaller than its cash-equivalent funds is the brokerage rounding or lagging:
    // never invent negative cash from it (a negative balance is margin debt and stays).
    if (reported >= 0 && cents < 0) cents = 0;
    if (cents === 0) continue;
    const amount = centsToDecimalString(cents);
    holdings.push({
      accountExternalId: accountId,
      securityKey: `CASH:${code}`,
      ticker: null,
      name: `Cash (${code})`,
      securityType: "cash",
      quantity: toDecimal6(amount),
      price: "1.000000",
      marketValueCents: cents,
      currency: code,
      priceAsOf: isoOrNull(page.asOf),
      raw: { balances: balances.filter((b) => currencyCode(b.currency?.code) === code) },
    });
  }
  return { holdings, skipped };
}

/** An account's transactions, page by page. `complete`: every one SnapTrade counts is here (without a count, a short page is the last). */
async function fetchTransactions(api: SnapFacade, accountId: string, start: string, end: string): Promise<{ rows: Activity[]; complete: boolean }> {
  const rows: Activity[] = [];
  for (let page = 0; page < TX_MAX_PAGES; page++) {
    const { data, total } = await api.transactions(accountId, start, end, rows.length);
    for (const d of data) rows.push(d);
    if (total != null ? rows.length >= total : data.length < TX_PAGE) return { rows, complete: true };
    if (!data.length) break;
  }
  return { rows, complete: false };
}

/**
 * Ledger transactions. `transaction_id` is the stable id when the brokerage gives one; otherwise
 * a hash of the row's content plus its occurrence (two identical rows on one day stay two rows).
 * Rows priced in a crypto asset (amount in coins, not money) are skipped and counted.
 */
function normalizeTransactions(a: ConnectionAccount, acts: Activity[]): { transactions: NormalizedTransaction[]; cryptoPriced: number } {
  const transactions: NormalizedTransaction[] = [];
  const seen = new Map<string, number>();
  let cryptoPriced = 0;
  for (const act of acts) {
    const date = (act.date ?? "").slice(0, 10);
    if (!isISODate(date) || act.amount == null || act.amount === "") continue;
    if (act.priced_in?.kind === "crypto") {
      cryptoPriced++;
      continue;
    }
    const ins = act.instrument;
    const symbol = ins && ins.kind !== "cash" ? ins.symbol?.trim() || null : null;
    const type = act.type?.trim() || "ACTIVITY";
    let externalId = act.transaction_id?.trim() || "";
    if (!externalId) {
      const hash = createHash("sha256")
        .update([a.id, act.date, type, act.amount, act.units, symbol ?? "", act.description ?? ""].join("|"))
        .digest("hex")
        .slice(0, 32);
      const n = (seen.get(hash) ?? 0) + 1;
      seen.set(hash, n);
      externalId = `st:${hash}:${n}`;
    }
    const investment = a.kind === "investment";
    transactions.push({
      externalId,
      accountExternalId: a.id,
      date,
      amountCents: decimalToCents(act.amount),
      currency: act.priced_in?.kind === "cash" ? currencyCode(act.priced_in.code) : "USD",
      description: (investment ? [type, symbol, act.description] : [act.description || type]).filter(Boolean).join(" · ").slice(0, 300),
      merchantName: investment ? (symbol ? `${type} ${symbol}` : type) : null,
      pending: false,
      providerCategory: `${investment ? "investment" : "snaptrade"}:${type.toLowerCase()}`,
      raw: act,
    });
  }
  return { transactions, cryptoPriced };
}

/** Statuses meaning "this account has no transaction history here" rather than a failure. */
const NO_HISTORY_STATUSES = new Set([400, 404, 410]);

async function syncSnaptrade(
  ctx: ConnectionContext<SnaptradeCredentials, SnaptradeConfig>,
  options: SyncOptions,
): Promise<SyncResult> {
  return syncSnaptradeWith(facade(ctx.providerConfig, ctx.credentials), ctx, options);
}

/** The sync against any SnapTrade API: the real one above, a stub in tests. */
export async function syncSnaptradeWith(
  api: SnapFacade,
  ctx: Pick<ConnectionContext<SnaptradeCredentials, SnaptradeConfig>, "lastSuccessAt"> &
    Partial<Pick<ConnectionContext<SnaptradeCredentials, SnaptradeConfig>, "timezone" | "knownAccounts">>,
  options: SyncOptions,
): Promise<SyncResult> {
  const warnings: string[] = [];
  try {
    const list = await api.listAccounts();
    const institutions = new Map<string, string>();
    const disconnected = new Set<string>();
    try {
      for (const c of await api.listConnections()) {
        const name = c.brokerage?.display_name || c.brokerage?.name || c.name || "";
        if (c.id && name) institutions.set(c.id, name);
        if (!c.disabled) continue;
        if (c.id) disconnected.add(c.id);
        warnings.push(`${name || "A brokerage"} is disconnected at SnapTrade: reconnect it from this connection's menu ("Link another brokerage").`);
      }
    } catch (err) {
      warnings.push(`Brokerage names: ${toProviderError(err).message}`);
    }

    const accounts: NormalizedAccount[] = [];
    const holdings: NormalizedHolding[] = [];
    const transactions: NormalizedTransaction[] = [];
    const holdingsAuthoritativeFor: string[] = [];
    const lastSync = ctx.lastSuccessAt ? isoDateOf(ctx.lastSuccessAt, ctx.timezone) : null;
    const known = new Map((ctx.knownAccounts ?? []).map((k) => [k.externalId, k]));
    /**
     * Each account's own window: a week before its transactions were last complete (`metadata.transactionsThrough`), which
     * is earlier than the connection's last sync while its brokerage is disconnected or its transactions keep failing.
     * A year on the first sync, a full resync, or for an account that is new to the connection.
     */
    function windowStart(accountId: string): string {
      if (options.fullResync || !lastSync || (ctx.knownAccounts && !known.has(accountId))) return addDays(options.today, -365);
      const through = known.get(accountId)?.metadata?.transactionsThrough;
      return addDays(typeof through === "string" && isISODate(through) && through < lastSync ? through : lastSync, -TX_OVERLAP_DAYS);
    }

    for (const a of list) {
      const institution = institutions.get(a.connection_id) ?? null;
      const mask = maskOf(a.masked_account_number);
      const label = a.display_name?.trim() || [institution, mask ? `…${mask}` : null].filter(Boolean).join(" ") || "SnapTrade account";
      let ownHoldings: NormalizedHolding[] | null = null;
      let skipped = 0;
      let positionsAsOf: string | null = null;

      if (a.kind === "investment") {
        try {
          const [page, balances] = await Promise.all([api.positions(a.id), api.balances(a.id)]);
          const r = holdingsFor(a.id, page, balances);
          ownHoldings = r.holdings;
          skipped = r.skipped;
          positionsAsOf = page.asOf;
          holdings.push(...r.holdings);
          holdingsAuthoritativeFor.push(a.id);
          if (r.skipped) warnings.push(`${label}: ${r.skipped} futures or CFD position(s) aren't shown as holdings.`);
        } catch (err) {
          warnings.push(`Holdings for ${label}: ${toProviderError(err).message}`);
        }
      }

      const value = a.net_value?.amount;
      const balance = snaptradeBalanceCents({
        netValueCents: value != null ? decimalToCents(value) : null,
        currency: currencyCode(a.net_value?.currency),
        holdings: ownHoldings,
        skipped,
      });
      if (!balance) warnings.push(`${label}: SnapTrade has no balance for this account now, so the last known one stays.`);
      // Priced on this sync when it came from the positions (their freshness time, else now).
      const balanceAsOf =
        balance?.from === "holdings" ? (isoOrNull(positionsAsOf) ?? new Date().toISOString()) : isoOrNull(a.sync_status?.balances);

      const metadata: Record<string, unknown> = {
        snaptradeKind: a.kind,
        brokerageAuthorization: a.connection_id,
        institutionId: a.institution_id ?? null,
        status: a.status ?? null,
      };
      accounts.push({
        externalId: a.id,
        name: label,
        officialName: a.display_name ?? null,
        mask,
        institutionName: institution,
        accountClass: accountClassOf(a),
        subtype: a.raw_type || a.kind,
        // Not said without a net value: a known account keeps its currency.
        currency: a.net_value?.currency ?? "",
        currentBalanceCents: balance?.cents ?? null,
        balanceAsOf,
        metadata,
      });

      // Annuities carry no transactions; mortgages report only a balance.
      if (a.kind === "annuity" || a.kind === "mortgage") continue;
      const start = windowStart(a.id);
      // Until they arrive, the next sync starts where this one did.
      metadata.transactionsThrough = addDays(start, TX_OVERLAP_DAYS);
      try {
        const { rows, complete } = await fetchTransactions(api, a.id, start, options.today);
        const r = normalizeTransactions(a, rows);
        transactions.push(...r.transactions);
        // Complete to SnapTrade's own last read of the brokerage; not yet while it still loads the history.
        const status = a.sync_status?.transactions;
        const synced = (status?.last_successful_sync ?? "").slice(0, 10);
        if (!complete) warnings.push(`${label}: SnapTrade sent only ${rows.length} of its transactions since ${start}. The next sync asks for them again.`);
        else if (status?.initial_sync_completed !== false) {
          if (isISODate(synced)) metadata.transactionsThrough = synced < options.today ? synced : options.today;
          else if (!disconnected.has(a.connection_id)) metadata.transactionsThrough = options.today;
        }
        if (r.cryptoPriced) warnings.push(`${label}: ${r.cryptoPriced} crypto-for-crypto trade(s) skipped (no dollar amount).`);
      } catch (err) {
        const status = statusOf(err);
        if (a.kind !== "investment" && status && NO_HISTORY_STATUSES.has(status)) continue;
        warnings.push(`Transactions for ${label}: ${toProviderError(err).message}`);
      }
    }
    return { accounts, holdings, transactions, holdingsAuthoritativeFor, warnings };
  } catch (err) {
    throw toProviderError(err);
  }
}

export const snaptradeAdapter: ProviderAdapter<SnaptradeConfig, SnaptradeCredentials> = {
  providerId: "snaptrade",
  configSchema: snaptradeConfigSchema,
  credentialsSchema: snaptradeCredentialsSchema,
  // No registered user: the requests are made with the key alone, as the person it was issued to (`facade`).
  opensHoldersAccounts: (c) => !(c.userId && c.userSecret),
  async validateConfig(config: unknown): Promise<ValidationResult> {
    const parsed = snaptradeConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid SnapTrade config" };
    try {
      await facade(parsed.data, {}).listAccounts();
      return { ok: true };
    } catch (err) {
      const e = toProviderError(err);
      // Commercial keys need a registered user to list accounts; credentials are still valid.
      if (e.code === "provider" && /user/i.test(e.message)) return { ok: true, warnings: [e.message] };
      return { ok: false, error: e.message };
    }
  },
  syncConnection: syncSnaptrade,
};

/** Connection Portal URL so the user can link a brokerage to their SnapTrade user. */
export async function createSnaptradePortalLink(
  config: SnaptradeConfig,
  creds: SnaptradeCredentials,
): Promise<string | null> {
  try {
    return (await facade(config, creds).portalLink()) ?? null;
  } catch (err) {
    throw toProviderError(err);
  }
}
