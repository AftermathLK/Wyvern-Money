/**
 * Quote refresher (yahoo-finance2 v4) with a DB cache in `security_prices`.
 *
 * Runs from the cron scheduler and from the "Refresh quotes" action, so it must not import
 * server-only modules. Provider-reported holdings and balances are never rewritten here; only
 * manual holdings (and the balances of manual accounts made of them) are revalued from quotes.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import YahooFinance from "yahoo-finance2";
import { z } from "zod";
import { todayISO, type ISODate } from "@/lib/dates";
import { db, type DbOrTx } from "@/lib/db";
import { accounts, holdings, households, securityDividends, securityPriceHistory, securityPrices, type SecurityType } from "@/lib/db/schema";
import { BENCHMARK_SYMBOLS } from "@/lib/finance/benchmarks";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { expenseFromYahoo } from "@/lib/finance/fund-fees";
import { classifyAsset, priceChangeBps } from "@/lib/finance/investments";
import { quantityTimesPriceToCents, sumCents, toDecimal6 } from "@/lib/money";
import { snapshotAccount } from "@/lib/providers/snapshots";
import { normalizeTicker, quoteSymbol, sortUnpriced } from "./symbols";
import { barDay, fundSearchQueries, historyFetchStart, newSplit, readChartEvents, readSplitRatios } from "./history";

export { normalizeTicker, quoteSymbol };

export const QUOTE_MAX_AGE_MS = 15 * 60 * 1000;
const PROFILE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PROFILES_PER_RUN = 12;
const BATCH = 40;

let client: InstanceType<typeof YahooFinance> | null = null;
function yf() {
  client ??= new YahooFinance({
    suppressNotices: ["yahooSurvey", "ripHistorical"],
    versionCheck: false,
    validation: { logErrors: false, logOptionsErrors: false },
    queue: { concurrency: 2 },
    logger: {
      info: () => {},
      warn: () => {},
      error: (...args: unknown[]) => console.warn("[quotes]", ...args),
      debug: () => {},
      dir: () => {},
    },
  });
  return client;
}

/**
 * The fields read from a Yahoo quote. yahoo-finance2's own validation rejects a whole batch when
 * one symbol comes back as a stub (BRK.B did), so results are fetched unvalidated and each one is
 * checked here; a quote without a usable price is skipped.
 */
const yahooQuote = z.object({
  symbol: z.string(),
  regularMarketPrice: z.number().finite().positive(),
  regularMarketPreviousClose: z.number().finite().nullish(),
  regularMarketTime: z.union([z.date(), z.number(), z.string()]).nullish(),
  quoteType: z.string().nullish(),
  currency: z.string().nullish(),
  longName: z.string().nullish(),
  shortName: z.string().nullish(),
  fullExchangeName: z.string().nullish(),
});
type YahooQuote = z.infer<typeof yahooQuote>;

function quoteTime(t: YahooQuote["regularMarketTime"]): string | null {
  if (t == null) return null;
  const d = t instanceof Date ? t : typeof t === "number" ? new Date(t < 1e12 ? t * 1000 : t) : new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Quotes for one batch; if the batch request fails, each symbol is tried on its own (`unanswered`: those that failed too). */
async function fetchQuotes(symbols: string[]): Promise<{ quotes: YahooQuote[]; unanswered: string[] }> {
  const parse = (list: unknown) =>
    (Array.isArray(list) ? list : []).flatMap((q) => {
      const r = yahooQuote.safeParse(q);
      return r.success ? [r.data] : [];
    });
  try {
    return { quotes: parse(await yf().quote(symbols, { return: "array" }, { validateResult: false })), unanswered: [] };
  } catch (err) {
    console.warn(`[quotes] batch of ${symbols.length} failed, trying one at a time:`, err instanceof Error ? err.message : err);
  }
  const quotes: YahooQuote[] = [];
  const unanswered: string[] = [];
  for (const s of symbols) {
    try {
      quotes.push(...parse(await yf().quote([s], { return: "array" }, { validateResult: false })));
    } catch {
      unanswered.push(s);
    }
  }
  if (unanswered.length) console.warn(`[quotes] ${unanswered.length}/${symbols.length} symbol(s) failed on their own too`);
  return { quotes, unanswered };
}

const QUOTE_TYPE_TO_SECURITY: Record<string, SecurityType> = {
  EQUITY: "equity",
  ETF: "etf",
  MUTUALFUND: "mutual_fund",
  CRYPTOCURRENCY: "crypto",
  MONEYMARKET: "cash",
};

interface QuoteRaw {
  quoteType?: string;
  regularMarketTime?: string | null;
  category?: string | null;
  profileFetchedAt?: string | null;
  /** The first day a full history fetch asked for. */
  historyStart?: string | null;
  /** The newest split the stored history was fetched after. */
  lastSplit?: string | null;
  /** A fund's yearly cost from its profile, in ppm (`finance/fund-fees.ts`); null = none given; absent = not asked yet. */
  expensePpm?: number | null;
  error?: string;
}

export interface RefreshResult {
  requested: number;
  updated: string[];
  /** No price this time, though there should have been one. */
  failed: string[];
  /** Codes Yahoo has no price for and never had: a plan's own fund codes, a bank's cash sweep (`sortUnpriced`). */
  notListed: string[];
  skippedFresh: number;
  /** Symbols whose daily closes were added or refreshed. */
  historyUpdated: number;
}

/** Holdings worth quoting: anything with a ticker, except manual ones priced by hand (cash, private assets). */
export const quotableHolding = and(
  isNotNull(holdings.ticker),
  sql`not (${holdings.isManual} and coalesce((${holdings.metadata}->>'priceOverride')::boolean, false))`,
);

/** Quote symbols of everything held anywhere (all households) — the cron refresh set. */
async function allHeldSymbols(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ ticker: holdings.ticker, securityType: holdings.securityType })
    .from(holdings)
    .where(quotableHolding);
  return rows.map((r) => quoteSymbol(r.ticker, r.securityType)).filter((t): t is string => !!t);
}

/** What a scheduled refresh asks for: everything held and the market comparison's funds. Nothing while nobody here invests. */
export async function scheduledSymbols(): Promise<string[]> {
  const held = await allHeldSymbols();
  if (held.length) return [...held, ...BENCHMARK_SYMBOLS];
  // Balances alone are compared with the market too.
  const investing = await db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.accountClass, ["investment", "retirement"])).limit(1);
  return investing.length ? [...BENCHMARK_SYMBOLS] : [];
}

/**
 * Fetch quotes for `symbols` (from `quoteSymbol`; default: `scheduledSymbols`) unless cached within `maxAgeMs`, upsert them into `security_prices`, backfill
 * sector/category profiles slowly, then revalue manual holdings quoted by those symbols.
 */
export async function refreshQuotes(opts: { symbols?: string[]; maxAgeMs?: number; history?: boolean } = {}): Promise<RefreshResult> {
  const symbols = opts.symbols ?? (await scheduledSymbols());
  const wanted = [...new Set(symbols.map(normalizeTicker).filter((t): t is string => !!t))];
  if (!wanted.length) return { requested: 0, updated: [], failed: [], notListed: [], skippedFresh: 0, historyUpdated: 0 };
  const maxAge = opts.maxAgeMs ?? QUOTE_MAX_AGE_MS;
  const cached = await db.select().from(securityPrices).where(inArray(securityPrices.ticker, wanted));
  const cachedBy = new Map(cached.map((c) => [c.ticker, c]));
  const stale = wanted.filter((t) => {
    const c = cachedBy.get(t);
    return !c || Date.now() - c.fetchedAt.getTime() > maxAge;
  });

  const updated: string[] = [];
  const unpriced: string[] = [];
  const unanswered = new Set<string>();
  for (let i = 0; i < stale.length; i += BATCH) {
    const batch = stale.slice(i, i + BATCH);
    const asked = new Set(batch);
    const answer = await fetchQuotes(batch);
    for (const t of answer.unanswered) unanswered.add(t);
    const seen = new Set<string>();
    for (const q of answer.quotes) {
      const ticker = normalizeTicker(q.symbol);
      if (!ticker || !asked.has(ticker) || seen.has(ticker)) continue;
      seen.add(ticker);
      const price = toDecimal6(q.regularMarketPrice);
      const prev = q.regularMarketPreviousClose && q.regularMarketPreviousClose > 0 ? toDecimal6(q.regularMarketPreviousClose) : null;
      const prior = cachedBy.get(ticker);
      const priorRaw = (prior?.raw ?? {}) as QuoteRaw;
      const name = q.longName || q.shortName || prior?.name || null;
      const quoteType = String(q.quoteType ?? priorRaw.quoteType ?? "");
      const raw: QuoteRaw = {
        quoteType,
        regularMarketTime: quoteTime(q.regularMarketTime),
        category: priorRaw.category ?? null,
        profileFetchedAt: priorRaw.profileFetchedAt ?? null,
        historyStart: priorRaw.historyStart ?? null,
        lastSplit: priorRaw.lastSplit ?? null,
        // Absent until a profile asked for it, so a fund whose profile predates fund costs is asked again.
        ...(priorRaw.expensePpm !== undefined ? { expensePpm: priorRaw.expensePpm } : {}),
      };
      const assetClass = classifyAsset({
        ticker,
        name,
        securityType: QUOTE_TYPE_TO_SECURITY[quoteType] ?? "other",
        quoteType,
        category: raw.category,
      });
      const row = {
        ticker,
        name,
        // London prices come in pence ("GBp"): not pounds.
        currency: q.currency === "GBp" ? "GBX" : (q.currency || "USD").toUpperCase().slice(0, 3),
        price,
        previousClose: prev,
        dayChangeBps: priceChangeBps(price, prev),
        assetClass,
        exchange: q.fullExchangeName || prior?.exchange || null,
        fetchedAt: new Date(),
        raw,
      };
      await db
        .insert(securityPrices)
        .values({ ...row, sector: prior?.sector ?? null })
        .onConflictDoUpdate({ target: securityPrices.ticker, set: row });
      updated.push(ticker);
    }
    for (const t of batch) if (!seen.has(t)) unpriced.push(t);
  }
  const skippedFresh = wanted.length - stale.length;
  const { failed, notListed } = sortUnpriced(unpriced, {
    pricedBefore: new Set(cachedBy.keys()),
    unanswered,
    yahooWorks: updated.length + skippedFresh > 0,
  });

  await backfillProfiles(wanted);
  if (updated.length) await revalueManualHoldings(updated);
  const history = opts.history === false ? { updated: 0 } : await refreshPriceHistory(wanted);
  return { requested: wanted.length, updated, failed, notListed, skippedFresh, historyUpdated: history.updated };
}

/* Price history ------------------------------------------------------------------------------------ */

/** Each symbol's history is asked for at most this often (the quotes job runs several times a day). */
const HISTORY_REFETCH_MS = 12 * 60 * 60 * 1000;
/** Symbols per run, oldest first: a large first backfill spreads over a few runs. */
const HISTORY_PER_RUN = 25;

const chartResult = z.object({
  meta: z.object({ exchangeTimezoneName: z.string().nullish() }).passthrough(),
  quotes: z.array(z.object({ date: z.coerce.date(), close: z.number().nullish() }).passthrough()),
  events: z.unknown().optional(),
});

/** Daily closes, dividends and splits from `from` to today. Split-adjusted closes, not dividend-adjusted ones. */
async function fetchHistory(ticker: string, from: ISODate) {
  const parsed = chartResult.safeParse(
    await yf().chart(ticker, { period1: from, interval: "1d", events: "div|split", return: "array" }, { validateResult: false }),
  );
  if (!parsed.success) throw new Error("unexpected chart shape");
  const zone = parsed.data.meta.exchangeTimezoneName || "UTC";
  const closes = new Map<ISODate, string>();
  for (const bar of parsed.data.quotes) {
    const day = barDay(bar.date, zone);
    if (day && typeof bar.close === "number" && Number.isFinite(bar.close) && bar.close > 0) closes.set(day, toDecimal6(bar.close));
  }
  return { closes, ...readChartEvents(parsed.data.events, zone) };
}

/**
 * A fund's daily closes (split-adjusted) and splits with their ratios from `from` on, for a retirement plan's statements;
 * nothing is stored. Null when Yahoo has nothing for the symbol. Only the symbol travels.
 */
export async function fetchDailyPrices(
  symbol: string,
  from: ISODate,
): Promise<{ closes: Map<ISODate, number>; splits: Map<ISODate, { numerator: number; denominator: number }> } | null> {
  const ticker = normalizeTicker(symbol);
  if (!ticker) return null;
  try {
    const parsed = chartResult.safeParse(
      await yf().chart(ticker, { period1: from, interval: "1d", events: "split", return: "array" }, { validateResult: false }),
    );
    if (!parsed.success) return null;
    const zone = parsed.data.meta.exchangeTimezoneName || "UTC";
    const closes = new Map<ISODate, number>();
    for (const bar of parsed.data.quotes) {
      const day = barDay(bar.date, zone);
      // Six decimals, as stored closes are: Yahoo's floats carry noise past them.
      if (day && typeof bar.close === "number" && Number.isFinite(bar.close) && bar.close > 0) closes.set(day, Number(toDecimal6(bar.close)));
    }
    return closes.size ? { closes, splits: readSplitRatios(parsed.data.events, zone) } : null;
  } catch {
    return null;
  }
}

const searchResult = z.object({
  quotes: z.array(z.object({ symbol: z.string(), quoteType: z.string().nullish(), longname: z.string().nullish(), shortname: z.string().nullish() }).passthrough()),
});

/**
 * Mutual funds and ETFs Yahoo finds for a fund's name (a plan's own share class often has no ticker, while its sister
 * classes do). Only the name travels; the last words are dropped one at a time until something is found.
 */
export async function searchFundSymbols(name: string): Promise<{ symbol: string; name: string }[]> {
  for (const query of fundSearchQueries(name)) {
    try {
      const parsed = searchResult.safeParse(await yf().search(query, { quotesCount: 10, newsCount: 0 }, { validateResult: false }));
      if (!parsed.success) continue;
      const found = parsed.data.quotes
        .filter((q) => q.quoteType === "MUTUALFUND" || q.quoteType === "ETF")
        .map((q) => ({ symbol: normalizeTicker(q.symbol), name: q.longname || q.shortname || q.symbol }))
        .filter((q): q is { symbol: string; name: string } => !!q.symbol);
      if (found.length) return found.slice(0, 6);
    } catch {
      // Try the next spelling.
    }
  }
  return [];
}

async function storeHistory(ticker: string, h: Awaited<ReturnType<typeof fetchHistory>>) {
  const values = [...h.closes].map(([date, close]) => ({ ticker, date, close }));
  for (let i = 0; i < values.length; i += 500) {
    await db
      .insert(securityPriceHistory)
      .values(values.slice(i, i + 500))
      .onConflictDoUpdate({ target: [securityPriceHistory.ticker, securityPriceHistory.date], set: { close: sql`excluded.close` } });
  }
  const dividends = [...h.dividends].map(([exDate, amount]) => ({ ticker, exDate, amount }));
  for (let i = 0; i < dividends.length; i += 500) {
    await db
      .insert(securityDividends)
      .values(dividends.slice(i, i + 500))
      .onConflictDoUpdate({ target: [securityDividends.ticker, securityDividends.exDate], set: { amount: sql`excluded.amount` } });
  }
}

/**
 * Daily closes and dividends for symbols that have a quote, into `security_price_history` and
 * `security_dividends`: the whole range the first time (400 days, about ten years for a market
 * comparison fund), then the days since the newest stored one. A new split re-scales every earlier
 * close and dividend at Yahoo, so the stored days are fetched again. Only market data travels.
 */
export async function refreshPriceHistory(symbols: string[]): Promise<{ updated: number; failed: string[] }> {
  const wanted = [...new Set(symbols.map(normalizeTicker).filter((t): t is string => !!t))];
  if (!wanted.length) return { updated: 0, failed: [] };
  const rows = await db
    .select({ ticker: securityPrices.ticker, through: securityPrices.historyThrough, fetchedAt: securityPrices.historyFetchedAt, raw: securityPrices.raw })
    .from(securityPrices)
    .where(inArray(securityPrices.ticker, wanted));
  const due = rows
    .filter((r) => !r.fetchedAt || Date.now() - r.fetchedAt.getTime() > HISTORY_REFETCH_MS)
    .sort((a, b) => (a.fetchedAt?.getTime() ?? 0) - (b.fetchedAt?.getTime() ?? 0))
    .slice(0, HISTORY_PER_RUN);
  const today = todayISO("UTC");
  let updated = 0;
  const failed: string[] = [];
  for (const r of due) {
    const raw = (r.raw ?? {}) as QuoteRaw;
    let through = r.through;
    let historyStart = raw.historyStart ?? null;
    let lastSplit = raw.lastSplit ?? null;
    try {
      const plan = historyFetchStart({ through: r.through, historyStart }, today, BENCHMARK_SYMBOLS.includes(r.ticker));
      let got = await fetchHistory(r.ticker, plan.from);
      if (r.through && newSplit(got.splits, lastSplit)) {
        const [{ first }] = await db
          .select({ first: sql<string | null>`min(${securityPriceHistory.date})::text` })
          .from(securityPriceHistory)
          .where(eq(securityPriceHistory.ticker, r.ticker));
        if (first && first < plan.from) got = await fetchHistory(r.ticker, first);
      }
      await storeHistory(r.ticker, got);
      const split = got.splits.at(-1);
      if (split && (!lastSplit || split > lastSplit)) lastSplit = split;
      if (plan.full) historyStart = plan.from;
      const newest = [...got.closes.keys()].reduce<string | null>((m, d) => (!m || d > m ? d : m), null);
      if (newest && (!through || newest > through)) through = newest;
      if (got.closes.size) updated++;
    } catch (err) {
      failed.push(r.ticker);
      console.warn(`[quotes] no price history for ${r.ticker}:`, err instanceof Error ? err.message : err);
    }
    // A symbol Yahoo has no history for waits like the rest instead of being asked every run.
    await db
      .update(securityPrices)
      .set({
        historyThrough: through,
        historyFetchedAt: new Date(),
        raw: sql`coalesce(${securityPrices.raw}, '{}'::jsonb) || ${JSON.stringify({ historyStart, lastSplit })}::jsonb`,
      })
      .where(eq(securityPrices.ticker, r.ticker));
  }
  return { updated, failed };
}

/** Sector (equities) or fund category and a fund's yearly cost, refreshed at most monthly and a few per run. */
async function backfillProfiles(tickers: string[]) {
  const rows = await db.select().from(securityPrices).where(inArray(securityPrices.ticker, tickers));
  const due = rows
    .filter((r) => {
      const raw = (r.raw ?? {}) as QuoteRaw;
      const qt = raw.quoteType ?? "";
      if (!["EQUITY", "ETF", "MUTUALFUND"].includes(qt)) return false;
      if (qt !== "EQUITY" && raw.expensePpm === undefined) return true;
      return !raw.profileFetchedAt || Date.now() - Date.parse(raw.profileFetchedAt) > PROFILE_MAX_AGE_MS;
    })
    .slice(0, PROFILES_PER_RUN);
  for (const r of due) {
    const raw = (r.raw ?? {}) as QuoteRaw;
    let sector: string | null = r.sector;
    let category: string | null = raw.category ?? null;
    let expensePpm: number | null = raw.expensePpm ?? null;
    try {
      // Yahoo's fund profiles often miss optional fields the schema expects: read them defensively.
      const s = (await yf().quoteSummary(r.ticker, { modules: ["assetProfile", "fundProfile"] }, { validateResult: false })) as {
        assetProfile?: { sector?: unknown };
        fundProfile?: { categoryName?: unknown; feesExpensesInvestment?: { netExpRatio?: unknown; annualReportExpenseRatio?: unknown } };
      };
      sector = typeof s.assetProfile?.sector === "string" && s.assetProfile.sector ? s.assetProfile.sector : null;
      category = typeof s.fundProfile?.categoryName === "string" && s.fundProfile.categoryName ? s.fundProfile.categoryName : null;
      // Net of fee waivers when the profile says, else the prospectus figure.
      const fees = s.fundProfile?.feesExpensesInvestment;
      expensePpm = raw.quoteType === "EQUITY" ? null : expenseFromYahoo(fees?.netExpRatio, fees?.annualReportExpenseRatio);
    } catch {
      // Profiles are optional: keep what we have and try again next month.
    }
    const nextRaw: QuoteRaw = { ...raw, category, expensePpm, profileFetchedAt: new Date().toISOString() };
    await db
      .update(securityPrices)
      .set({
        sector: sector ?? category,
        assetClass: classifyAsset({
          ticker: r.ticker,
          name: r.name,
          securityType: QUOTE_TYPE_TO_SECURITY[raw.quoteType ?? ""] ?? "other",
          quoteType: raw.quoteType,
          category,
        }),
        raw: nextRaw,
      })
      .where(eq(securityPrices.ticker, r.ticker));
  }
}

/** Recompute a manual account's balance as the sum of its holdings, then snapshot it for today. */
export async function recomputeManualAccount(tx: DbOrTx, accountId: string) {
  const acct = await tx.query.accounts.findFirst({ where: eq(accounts.id, accountId) });
  if (!acct || acct.provider !== "manual") return;
  const rows = await tx.select({ v: holdings.marketValueCents }).from(holdings).where(eq(holdings.accountId, accountId));
  const balance = sumCents(rows.map((r) => r.v));
  await tx.update(accounts).set({ currentBalanceCents: balance, balanceUpdatedAt: new Date(), updatedAt: new Date() }).where(eq(accounts.id, accountId));
  const hh = await tx.query.households.findFirst({ where: eq(households.id, acct.householdId) });
  await snapshotAccount(tx, accountId, todayISO(hh?.timezone), "manual");
}

/**
 * Revalue manual holdings priced from quotes (provider holdings are left as reported). One account at a time, its holdings
 * read under its lock: a lot saved while the quotes were on their way counts at its new share count.
 */
export async function revalueManualHoldings(symbols: string[]) {
  const quotes = await db.select().from(securityPrices).where(inArray(securityPrices.ticker, symbols));
  const priceBy = new Map(quotes.map((q) => [q.ticker, q]));
  const quoteFor = (h: { ticker: string | null; securityType: SecurityType }) => priceBy.get(quoteSymbol(h.ticker, h.securityType) ?? "");
  const manual = await db
    .select({ accountId: holdings.accountId, ticker: holdings.ticker, securityType: holdings.securityType })
    .from(holdings)
    .innerJoin(accounts, eq(accounts.id, holdings.accountId))
    .where(and(eq(holdings.isManual, true), eq(accounts.provider, "manual"), quotableHolding));
  for (const accountId of new Set(manual.filter(quoteFor).map((h) => h.accountId))) {
    await db.transaction(async (tx) => {
      await lockAccounts(tx, [accountId]);
      const rows = await tx
        .select()
        .from(holdings)
        .where(and(eq(holdings.accountId, accountId), eq(holdings.isManual, true), quotableHolding));
      for (const h of rows) {
        const q = quoteFor(h);
        if (!q || q.currency !== h.currency) continue; // a price in another currency isn't this holding's
        await tx
          .update(holdings)
          .set({ price: q.price, marketValueCents: quantityTimesPriceToCents(h.quantity, q.price), priceAsOf: q.fetchedAt, updatedAt: new Date() })
          .where(eq(holdings.id, h.id));
      }
      await recomputeManualAccount(tx, accountId);
    });
  }
}
