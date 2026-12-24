import { z } from "zod";
import type { AccountClass } from "@/lib/db/schema/enums";
import { addDays, dayLabel, epochSecondsToISO, isoDateOf, toEpochSeconds } from "@/lib/dates";
import {
  MoneyError,
  currencyCode,
  decimalToCents,
  decimalToScaled,
  quantityTimesPriceToCents,
  toDecimal6,
  unitPriceFromValue,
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
import { FETCH_FAILURE_TEXT, fetchFailureKind } from "@/lib/http/fetch-failure";
import { isSimplefinUrl } from "./address";

/**
 * SimpleFIN Bridge (https://www.simplefin.org/protocol.html)
 * Guardrails: 24 requests/day/connection, 90-day max window, 7-day overlap on routine syncs (longer, in a second
 * request, for an account whose own feed had stopped: see `accountsBehind`),
 * `pending=1` only when the user enabled it (never send pending=0), `errors`/`errlist` surfaced
 * as warnings without discarding returned data. One connection carries many banks, so each account, transaction and
 * holdings list is read on its own: a figure that can't be read is left out with a warning, never the whole sync.
 * A pending charge simply stops being listed when it posts (under another id) or is cancelled: the window reaches back to the
 * oldest one stored, and `pendingListedFor` names the accounts for which a missing one is gone.
 */
export const SIMPLEFIN_DAILY_LIMIT = 24;
export const SIMPLEFIN_MAX_WINDOW_DAYS = 90;
export const SIMPLEFIN_OVERLAP_DAYS = 7;

export const simplefinCredentialsSchema = z.object({
  accessUrl: z.url({ protocol: /^https$/ }),
});
export type SimplefinCredentials = z.infer<typeof simplefinCredentialsSchema>;

/** A moment in seconds, up to the year 9999 (a feed sending milliseconds is past it). */
const epochSeconds = z.coerce.number().min(0).max(253_402_300_799);

const sfTransaction = z.object({
  id: z.string(),
  posted: epochSeconds.default(0),
  amount: z.union([z.string(), z.number()]),
  description: z.string().nullish().catch(null),
  payee: z.string().nullish().catch(null),
  memo: z.string().nullish().catch(null),
  transacted_at: epochSeconds.nullish().catch(null),
  pending: z.boolean().nullish(),
});
type SfTransaction = z.infer<typeof sfTransaction>;

const sfHolding = z
  .object({
    id: z.string().optional().nullable(),
    symbol: z.string().optional().nullable(),
    description: z.string().optional().nullable(),
    shares: z.union([z.string(), z.number()]).optional().nullable(),
    market_value: z.union([z.string(), z.number()]).optional().nullable(),
    cost_basis: z.union([z.string(), z.number()]).optional().nullable(),
    purchase_price: z.union([z.string(), z.number()]).optional().nullable(),
    currency: z.string().optional().nullable(),
  })
  .passthrough();

const sfAccount = z
  .object({
    id: z.string(),
    name: z.string(),
    currency: z.string().nullish(),
    balance: z.union([z.string(), z.number()]),
    "available-balance": z.union([z.string(), z.number()]).nullish().catch(null),
    "balance-date": epochSeconds.optional().catch(undefined),
    org: z
      .object({ name: z.string().optional().nullable(), domain: z.string().optional().nullable() })
      .passthrough()
      .nullish(),
    conn_id: z.string().nullish(),
    transactions: z.array(z.unknown()).nullish(),
    holdings: z.array(z.unknown()).nullish(),
  })
  .passthrough();
type SfAccount = z.infer<typeof sfAccount>;

const sfResponse = z
  .object({
    errors: z.array(z.string()).nullish(),
    errlist: z
      .array(z.object({ code: z.string().nullish(), msg: z.string().nullish() }).passthrough())
      .nullish(),
    accounts: z.array(z.unknown()).default([]),
    connections: z.array(z.object({ conn_id: z.string(), name: z.string().nullish() }).passthrough()).nullish(),
  })
  .passthrough();

function decodeSetupToken(token: string): URL {
  let decoded: string;
  try {
    decoded = Buffer.from(token.trim(), "base64").toString("utf8").trim();
  } catch {
    throw new ProviderError("Setup token is not valid base64.", "config");
  }
  let url: URL;
  try {
    url = new URL(decoded);
  } catch {
    throw new ProviderError("Setup token does not decode to a claim URL.", "config");
  }
  if (!isSimplefinUrl(url)) throw new ProviderError("That setup token isn't from SimpleFIN Bridge (simplefin.org). Make one there and paste it here.", "config");
  return url;
}

/**
 * SimpleFIN didn't answer: the kind of failure, never the network library's text. Redirects aren't
 * followed (they would carry the access URL's credentials elsewhere), so one means the address is
 * wrong: a "config" error, not a network one, which the scheduler would retry in 5 minutes.
 */
function unreachable(err: unknown): ProviderError {
  const kind = fetchFailureKind(err);
  return new ProviderError(`Couldn't reach SimpleFIN: ${FETCH_FAILURE_TEXT[kind]}.`, kind === "redirect" ? "config" : "network");
}

/** Exchange a one-time Setup Token for a long-lived Access URL (store encrypted, never show again). */
export async function claimSimplefinSetupToken(setupToken: string): Promise<string> {
  const claimUrl = decodeSetupToken(setupToken);
  const res = await fetch(claimUrl, { method: "POST", redirect: "error", headers: { "Content-Length": "0" }, signal: AbortSignal.timeout(30_000) }).catch(
    (err: unknown) => {
      throw unreachable(err);
    },
  );
  if (res.status === 403) {
    throw new ProviderError("This setup token was already claimed or is invalid. Generate a new one in SimpleFIN Bridge.", "auth");
  }
  if (!res.ok) throw new ProviderError(`Claim failed (HTTP ${res.status}).`, "provider");
  const accessUrl = (await res.text()).trim();
  const parsed = simplefinCredentialsSchema.safeParse({ accessUrl });
  if (!parsed.success || !isSimplefinUrl(accessUrl)) throw new ProviderError("SimpleFIN answered with something that isn't one of its own addresses.", "provider");
  return accessUrl;
}

function splitAccessUrl(accessUrl: string): { base: string; authorization: string } {
  const url = new URL(accessUrl);
  const user = decodeURIComponent(url.username);
  const pass = decodeURIComponent(url.password);
  url.username = "";
  url.password = "";
  return {
    base: url.toString().replace(/\/+$/, ""),
    authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`,
  };
}

/**
 * Best guess from the account's name (and sign) when an account is first seen; the owner can change
 * it in the account's settings, and a known account keeps its class. Explicit deposit words win
 * ("Investment Checking" is checking); a negative balance with no other clue is almost always a card
 * (a rewards card named by its brand alone).
 */
export function classify(name: string, hasHoldings: boolean, balanceCents: number): AccountClass {
  const n = name.toLowerCase();
  if (/(401k|401\(k\)|403b|\bira\b|\broth\b|retire|pension|\bhsa\b|\btsp\b)/.test(n)) return "retirement";
  if (/(checking|chequing|share draft)/.test(n)) return "checking";
  if (/(saving|money market|\bcd\b|certificate)/.test(n)) return "savings";
  if (/(mortgage|heloc|loan|line of credit|\bauto\b|student)/.test(n)) return "loan";
  if (/(credit|card|visa|mastercard|amex|american express|discover|sapphire|freedom)/.test(n)) return "credit_card";
  if (hasHoldings || /(brokerage|invest|individual|joint tenant|trading|wallet)/.test(n)) return "investment";
  return balanceCents < 0 ? "credit_card" : "checking";
}

/** "Coin Wallet (00000000-0000-0000-0000-000000000000)" -> "Coin Wallet"; "Checking    1234" -> "Checking 1234". */
export function cleanAccountName(name: string): string {
  const cleaned = name
    .replace(/\s*\([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || name;
}

type SfHolding = z.infer<typeof sfHolding>;
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-^=/]{0,11}$/i;
const CRYPTO_EXCHANGE_RE = /(coinbase|kraken|gemini|binance|crypto\.com|bitstamp)/i;

const zeroDecimal = (d: string) => decimalToScaled(d, 6) === 0n;
const positiveDecimal = (d: string) => decimalToScaled(d, 6) > 0n;
function decimal6(v: string | number | null | undefined): string {
  if (v == null || v === "") return "0.000000";
  try {
    return toDecimal6(v);
  } catch {
    return "0.000000";
  }
}

/**
 * SimpleFIN holdings as institutions actually send them:
 * - `cost_basis` is the position's total cost at most institutions but the cost of ONE share at some.
 *   Decided per account by majority vote: a per-share figure sits near the current price,
 *   a total near the market value.
 * - "0.00" means unknown, not free: `purchase_price` x shares when that is given, else no basis.
 * - A fund name in `symbol` ("EXAMPLE INDEX FUND 10.00%") is not a ticker; the trailing
 *   allocation % is dropped so the holding's key stays stable as prices move.
 * - A coin wallet whose only position has no market value: the wallet balance is its value.
 * - A coin's own unit as its currency ("SHIB"/"SHIB"), a crypto exchange or a "crypto" description
 *   marks it `crypto`; values are in the account's currency.
 */
export function mapSimplefinHoldings(
  account: { externalId: string; currency: string; balanceCents: number; orgDomain: string | null },
  list: SfHolding[],
): NormalizedHolding[] {
  const rows = list
    .map((h) => {
      const symbol = (h.symbol ?? "").trim();
      const isTicker = TICKER_RE.test(symbol);
      const label = isTicker ? symbol : symbol.replace(/\s+\d+(\.\d+)?%$/, "").trim();
      return {
        h,
        symbol,
        isTicker,
        label,
        key: label || (h.id ?? "").trim(),
        description: (h.description ?? "").trim(),
        qty: decimal6(h.shares),
        mv: decimalToCents(decimal6(h.market_value)),
        basisFigure: decimal6(h.cost_basis),
        purchasePrice: decimal6(h.purchase_price),
      };
    })
    .filter((r) => r.key);

  // Weighted vote on what `cost_basis` means here: each position leans by how much closer the figure
  // is to its price than to its value (in log terms), so a 1-share position, where the two are equal,
  // doesn't vote. Floats only rank ratios; no money is computed with them.
  let lean = 0;
  for (const r of rows) {
    const basis = Number(r.basisFigure);
    const value = r.mv / 100;
    const price = Number(unitPriceFromValue(r.mv, r.qty));
    if (!(basis > 0 && value > 0 && price > 0)) continue;
    lean += Math.abs(Math.log(basis / value)) - Math.abs(Math.log(basis / price));
  }
  const basisIsPerShare = lean > 0;

  const held = rows.filter((r) => !zeroDecimal(r.qty));
  const fillFromBalance = rows.every((r) => r.mv === 0) && held.length === 1 && account.balanceCents > 0;
  const exchange = CRYPTO_EXCHANGE_RE.test(account.orgDomain ?? "");

  return rows.map((r) => {
    const mv = fillFromBalance && r === held[0] ? account.balanceCents : r.mv;
    const ownUnit = !!r.symbol && r.h.currency?.trim().toUpperCase() === r.symbol.toUpperCase();
    const crypto = ownUnit || exchange || /\bcrypto/i.test(r.description);
    let costBasisCents: number | null = null;
    if (positiveDecimal(r.basisFigure)) {
      costBasisCents = basisIsPerShare ? quantityTimesPriceToCents(r.qty, r.basisFigure) : decimalToCents(r.basisFigure);
    } else if (positiveDecimal(r.purchasePrice)) {
      costBasisCents = quantityTimesPriceToCents(r.qty, r.purchasePrice);
    }
    return {
      accountExternalId: account.externalId,
      securityKey: r.key,
      ticker: r.isTicker ? r.symbol : null,
      name: r.description || r.label || "Holding",
      securityType: crypto ? "crypto" : "other",
      quantity: r.qty,
      // Exact unit price derived from market value / shares.
      price: unitPriceFromValue(mv, r.qty),
      marketValueCents: mv,
      costBasisCents,
      currency: ownUnit ? account.currency : currencyCode(r.h.currency, account.currency),
      externalId: r.h.id ?? null,
      raw: r.h,
    };
  });
}

/**
 * Accounts whose transactions a window from `start` misses, with the moment (epoch seconds) theirs are complete to.
 * One connection carries many banks: while one bank's link is broken SimpleFIN keeps answering for the others, so the
 * connection's last sync says nothing about that account. Its balance date does: it stands still until the link works
 * again. So an account is behind when its balance moved on from a date before the window, or when it is new to a
 * connection that has synced before (`floor`, all that SimpleFIN gives).
 */
export function accountsBehind(
  listed: { id: string; "balance-date"?: number }[],
  known: { externalId: string; metadata: Record<string, unknown> | null }[],
  window: { start: string; floor: string; timezone?: string },
): Map<string, number> {
  const behind = new Map<string, number>();
  if (window.start <= window.floor) return behind;
  const byId = new Map(known.map((k) => [k.externalId, k]));
  for (const a of listed) {
    const k = byId.get(a.id);
    if (!k) {
      behind.set(a.id, toEpochSeconds(window.floor));
      continue;
    }
    const through = Number(k.metadata?.balanceDate ?? 0);
    if (!(through > 0) || (a["balance-date"] ?? 0) <= through) continue;
    if (epochSecondsToISO(through, window.timezone) <= window.start) behind.set(a.id, through);
  }
  return behind;
}

/** One account as SimpleFIN sent it, its rows read one by one. */
interface ReadAccount {
  account: SfAccount;
  name: string;
  balanceCents: number;
  rows: { t: SfTransaction; amountCents: number }[];
  /** Rows that can't be read, as a warning names them. */
  unread: string[];
}

/** An amount in cents, or null when it isn't one ("N/A", an empty string). */
function readCents(value: string | number): number | null {
  try {
    return decimalToCents(value);
  } catch (err) {
    if (err instanceof MoneyError) return null;
    throw err;
  }
}

const field = (raw: unknown, key: string): unknown => (raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined);
const sent = (value: unknown) => (typeof value === "string" || typeof value === "number" ? `"${String(value).slice(0, 20)}"` : "missing");

/** 'Dec 18, Corner Shop, amount "N/A"': enough to find the row on the bank's own site. */
function unreadLabel(raw: unknown, problem: string, timezone: string): string {
  const when = [field(raw, "posted"), field(raw, "transacted_at")].map((v) => epochSeconds.safeParse(v)).find((p) => p.success && p.data > 0)?.data;
  const what = [field(raw, "description"), field(raw, "payee")].find((v): v is string => typeof v === "string" && !!v.trim());
  return [when ? dayLabel(epochSecondsToISO(when, timezone)) : null, what?.trim().slice(0, 40), problem].filter(Boolean).join(", ");
}

/** An account, or the warning when it can't be read as a whole: without a balance nothing of it is taken. */
function readSimplefinAccount(raw: unknown, timezone: string): ReadAccount | string {
  const parsed = sfAccount.safeParse(raw);
  const balanceCents = parsed.success ? readCents(parsed.data.balance) : null;
  if (!parsed.success || balanceCents === null) {
    const rawName = field(raw, "name");
    const name = typeof rawName === "string" && rawName.trim() ? cleanAccountName(rawName) : "An account";
    const balance = parsed.success || parsed.error.issues.some((i) => i.path[0] === "balance");
    const why = balance ? `its balance can't be read (${sent(field(raw, "balance"))})` : "what SimpleFIN sent for it can't be read";
    return `${name}: ${why}, so it wasn't updated. The next sync tries again.`;
  }
  const rows: ReadAccount["rows"] = [];
  const unread: string[] = [];
  for (const rawRow of parsed.data.transactions ?? []) {
    const t = sfTransaction.safeParse(rawRow);
    const amountCents = t.success ? readCents(t.data.amount) : null;
    if (t.success && amountCents !== null) {
      rows.push({ t: t.data, amountCents });
      continue;
    }
    const at = t.success ? "amount" : t.error.issues[0]?.path[0];
    const problem = at === "amount" ? `amount ${sent(field(rawRow, "amount"))}` : at === "posted" ? `date ${sent(field(rawRow, "posted"))}` : "details missing";
    unread.push(unreadLabel(rawRow, problem, timezone));
  }
  return { account: parsed.data, name: cleanAccountName(parsed.data.name), balanceCents, rows, unread };
}

/** An account's holdings, or null when one can't be read: a list with a gap would remove that holding. */
function readHoldings(account: Parameters<typeof mapSimplefinHoldings>[0], list: unknown[]): NormalizedHolding[] | null {
  const parsed = z.array(sfHolding).safeParse(list);
  if (!parsed.success) return null;
  try {
    return mapSimplefinHoldings(account, parsed.data);
  } catch (err) {
    if (err instanceof MoneyError) return null;
    throw err;
  }
}

async function syncSimplefin(
  ctx: ConnectionContext<SimplefinCredentials, null>,
  options: SyncOptions,
): Promise<SyncResult> {
  const usedToday = ctx.rateLimit.date === options.today ? ctx.rateLimit.count : 0;
  if (usedToday >= SIMPLEFIN_DAILY_LIMIT) {
    throw new ProviderError(
      `SimpleFIN daily limit reached (${SIMPLEFIN_DAILY_LIMIT} requests). Next sync allowed tomorrow.`,
      "rate_limit",
    );
  }

  // `end-date` is exclusive and read as midnight UTC: the day after tomorrow covers all of today in any time zone (west
  // of UTC, tomorrow's midnight UTC is still this afternoon or evening). 88 days back keeps the window within 90.
  const floor = addDays(options.today, -(SIMPLEFIN_MAX_WINDOW_DAYS - 2));
  let start = floor;
  if (!options.fullResync && ctx.lastSuccessAt) {
    const overlap = addDays(isoDateOf(ctx.lastSuccessAt, ctx.timezone), -SIMPLEFIN_OVERLAP_DAYS);
    start = overlap > floor ? overlap : floor;
  }
  // Back to the oldest charge stored as pending: what it became is listed from there on.
  const pendingSince = ctx.knownAccounts.flatMap((k) => k.pendingSince ?? []).sort()[0];
  if (pendingSince && addDays(pendingSince, -1) < start) start = addDays(pendingSince, -1) > floor ? addDays(pendingSince, -1) : floor;
  const end = addDays(options.today, 2);

  // Checked at every sync too: a connection saved before the rule, or brought in by a backup, never went through the claim.
  if (!isSimplefinUrl(ctx.credentials.accessUrl)) {
    throw new ProviderError("This connection's saved address isn't SimpleFIN Bridge's (simplefin.org), so it isn't used. Connect again with a new setup token.", "config");
  }
  const { base, authorization } = splitAccessUrl(ctx.credentials.accessUrl);
  let requestsUsed = 0;
  async function request(from: string) {
    const params = new URLSearchParams({ "start-date": String(toEpochSeconds(from)), "end-date": String(toEpochSeconds(end)) });
    if (ctx.settings.includePending) params.set("pending", "1");
    requestsUsed++;
    const counted = (e: ProviderError) => Object.assign(e, { requestsUsed });

    let res: Response;
    try {
      res = await fetch(`${base}/accounts?${params.toString()}`, {
        redirect: "error",
        headers: { Authorization: authorization, Accept: "application/json" },
        signal: AbortSignal.timeout(90_000),
      });
    } catch (err) {
      throw counted(unreachable(err));
    }
    if (res.status === 403 || res.status === 401) {
      throw counted(
        new ProviderError("SimpleFIN access was revoked or the access URL is invalid. Reconnect with a new setup token.", "auth", true),
      );
    }
    if (res.status === 402) throw counted(new ProviderError("SimpleFIN subscription payment required.", "auth", true));
    if (!res.ok) throw counted(new ProviderError(`SimpleFIN error HTTP ${res.status}`, "provider"));

    const parsedBody = sfResponse.safeParse(await res.json().catch(() => null));
    if (!parsedBody.success) throw counted(new ProviderError("SimpleFIN returned an unexpected response.", "provider"));
    const read = parsedBody.data.accounts.map((a) => readSimplefinAccount(a, ctx.timezone));
    const accounts = read.filter((r) => typeof r !== "string");
    // Not one account can be read: that is a failed sync, not a warning.
    if (read.length && !accounts.length) throw counted(new ProviderError("SimpleFIN returned an unexpected response.", "provider"));
    return { ...parsedBody.data, accounts, unreadable: read.filter((r) => typeof r === "string") };
  }

  let body = await request(start);
  // An account that is behind: everything again from where it stopped. If that isn't possible now, what came is kept
  // and the account's old date with it, so the next sync tries again.
  const listed = body.accounts.map((r) => r.account);
  const behind = accountsBehind(listed, ctx.knownAccounts, { start, floor, timezone: ctx.timezone });
  const notes: string[] = [];
  if (behind.size) {
    const from = addDays(epochSecondsToISO(Math.min(...behind.values())), -SIMPLEFIN_OVERLAP_DAYS);
    try {
      if (usedToday + requestsUsed >= SIMPLEFIN_DAILY_LIMIT) throw new ProviderError("SimpleFIN's daily limit is reached.", "rate_limit");
      body = await request(from > floor ? from : floor);
      behind.clear();
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      notes.push(`${behind.size} account${behind.size === 1 ? "" : "s"} may miss older transactions, fetched again on the next sync: ${err.message}`);
    }
  }
  const warnings: string[] = [
    ...body.unreadable,
    ...(body.errors ?? []),
    ...(body.errlist ?? []).map((e) => [e.code, e.msg].filter(Boolean).join(": ")),
    ...notes,
  ].filter(Boolean);

  const accounts: NormalizedAccount[] = [];
  const transactions: NormalizedTransaction[] = [];
  const holdings: NormalizedHolding[] = [];
  const holdingsAuthoritativeFor: string[] = [];
  const pendingListedFor: string[] = [];
  const connNames = new Map((body.connections ?? []).map((c) => [c.conn_id, c.name ?? null]));

  for (const { account: a, name, balanceCents, rows, unread } of body.accounts) {
    const known = ctx.knownAccounts.find((k) => k.externalId === a.id);
    const hasHoldings = (a.holdings?.length ?? 0) > 0;
    const institutionName = a.org?.name ?? (a.conn_id ? connNames.get(a.conn_id) : null) ?? a.org?.domain ?? null;
    const accountCurrency = currencyCode(a.currency);
    const balanceDate = a["balance-date"] ?? 0;
    // A row left out keeps the account's place, so later syncs ask for it again until it can be read (or SimpleFIN
    // no longer has it) instead of losing it once the routine window has moved on.
    const held = unread.length ? Number(known?.metadata?.balanceDate ?? 0) || toEpochSeconds(floor) : null;
    if (unread.length) {
      const more = unread.length > 3 ? `; and ${unread.length - 3} more` : "";
      warnings.unshift(
        `${name}: ${unread.length === 1 ? "1 transaction" : `${unread.length} transactions`} left out because SimpleFIN sent something that can't be read (${unread.slice(0, 3).join("; ")}${more}). Each sync tries again.`,
      );
    }
    accounts.push({
      externalId: a.id,
      name,
      institutionName,
      accountClass: known?.accountClass ?? classify(name, hasHoldings, balanceCents),
      currency: accountCurrency,
      // SimpleFIN balances already use "negative = owed" for liabilities.
      currentBalanceCents: balanceCents,
      availableBalanceCents: a["available-balance"] != null ? readCents(a["available-balance"]) : null,
      // Accounts whose bank link needs attention keep returning an old balance: keep its real date.
      balanceAsOf: balanceDate > 0 ? new Date(balanceDate * 1000).toISOString() : null,
      // Left out this time: how far its rows are complete is still what was known.
      metadata: { balanceDate: behind.get(a.id) ?? held ?? a["balance-date"] ?? known?.metadata?.balanceDate ?? null, orgDomain: a.org?.domain ?? null },
    });
    // Its pending charges are all here when the bank answered anew (a broken link keeps repeating old data) and every row could
    // be read. Switched off, none is asked for and the stored ones go the same way.
    const through = Number(known?.metadata?.balanceDate ?? 0);
    const anew = balanceDate ? balanceDate > through : !through;
    if (known?.pendingSince && anew && !unread.length && !behind.has(a.id)) pendingListedFor.push(a.id);
    for (const { t, amountCents } of rows) {
      const pending = t.pending === true || t.posted === 0;
      const ts = t.posted || t.transacted_at;
      transactions.push({
        externalId: t.id,
        accountExternalId: a.id,
        date: ts ? epochSecondsToISO(ts, ctx.timezone) : options.today,
        authorizedDate: t.transacted_at ? epochSecondsToISO(t.transacted_at, ctx.timezone) : null,
        amountCents,
        currency: accountCurrency,
        description: t.description || t.payee || t.memo || "Transaction",
        merchantName: t.payee ?? null,
        pending,
        raw: t,
      });
    }
    if (a.holdings) {
      const list = readHoldings({ externalId: a.id, currency: accountCurrency, balanceCents, orgDomain: a.org?.domain ?? null }, a.holdings);
      if (list) {
        holdingsAuthoritativeFor.push(a.id);
        holdings.push(...list);
      } else warnings.unshift(`${name}: its holdings can't be read, so they weren't updated. The next sync tries again.`);
    }
  }

  return { accounts, transactions, holdings, holdingsAuthoritativeFor, pendingListedFor, warnings, requestsUsed };
}

export const simplefinAdapter: ProviderAdapter<null, SimplefinCredentials> = {
  providerId: "simplefin",
  configSchema: null,
  credentialsSchema: simplefinCredentialsSchema,
  async validateConfig(): Promise<ValidationResult> {
    return { ok: true };
  },
  syncConnection: syncSimplefin,
};
