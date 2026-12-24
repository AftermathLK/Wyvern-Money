/**
 * Market prices for collection items (cron-safe): the daily job, the stored price history and what linking a price
 * needs. Metals come from the quotes machinery (Yahoo's front-month futures, `quotes.ts`), stored here once a day per
 * troy ounce; cards from `card-prices.ts`. Prices are global (`collectible_prices`); values are each item's own.
 */
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db";
import { collectiblePrices, collectionItems, households, securityPrices } from "@/lib/db/schema";
import { todayISO, type ISODate } from "@/lib/dates";
import { itemFacts, rebuildCollectionBalance } from "@/lib/finance/collection-balance";
import { lockAccounts } from "@/lib/finance/entry-balance";
import {
  EUR_USD_SYMBOL,
  marketValues,
  METAL_SYMBOLS,
  METAL_VARIANT,
  priceKey,
  priceKeyString,
  spotCents,
  type CardSource,
  type ItemPricingState,
  type Metal,
} from "@/lib/finance/collectible-prices";
import { CardPriceError, fetchCard, storeCardPrices } from "./card-prices";
import { latestPrices, priceDay } from "./collectible-history";
import { refreshQuotes } from "./quotes";
import { loggableError } from "@/lib/log-error";

/** Cards fetched per run at most (the job is daily; the rest wait for the next day). */
const CARDS_PER_RUN = 600;
/** Quotes for metals and the euro are fetched again when older than this. */
const QUOTE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** A cached quote's price when it's fresh enough (within two days). */
async function freshQuote(symbol: string): Promise<string | null> {
  const [r] = await db.select({ price: securityPrices.price, fetchedAt: securityPrices.fetchedAt }).from(securityPrices).where(eq(securityPrices.ticker, symbol));
  return r && Date.now() - r.fetchedAt.getTime() < 2 * 86_400_000 ? r.price : null;
}

/** Quotes for these metals (and the euro, for cards), fetched when older than six hours; failures only logged. */
export async function ensureMarketQuotes(metals: Metal[], euro: boolean): Promise<void> {
  const symbols = [...new Set(metals.map((m) => METAL_SYMBOLS[m]))];
  if (euro) symbols.push(EUR_USD_SYMBOL);
  if (!symbols.length) return;
  try {
    await refreshQuotes({ symbols, maxAgeMs: QUOTE_MAX_AGE_MS, history: false });
  } catch (err) {
    console.error("[collectibles] quotes failed", loggableError(err));
  }
}

/** Today's price per troy ounce for each metal with a fresh quote. Returns the metals stored. */
export async function storeMetalPrices(tx: DbOrTx, metals: Metal[], day: ISODate = priceDay()): Promise<Metal[]> {
  const stored: Metal[] = [];
  for (const metal of new Set(metals)) {
    const quote = await freshQuote(METAL_SYMBOLS[metal]);
    const cents = quote ? spotCents(quote) : null;
    if (cents === null) continue;
    const row = { source: "metal", cardId: metal, variant: METAL_VARIANT, day, usdCents: cents, eurCents: null, fetchedAt: new Date() };
    await tx
      .insert(collectiblePrices)
      .values(row)
      .onConflictDoUpdate({ target: [collectiblePrices.source, collectiblePrices.cardId, collectiblePrices.variant, collectiblePrices.day], set: row });
    stored.push(metal);
  }
  return stored;
}

/** Euros to dollars from a fresh quote, else null (a card with only a euro price then has no price that day). */
export const eurUsdRate = () => freshQuote(EUR_USD_SYMBOL);

export interface CollectibleJobResult {
  items: number;
  cards: number;
  /** Cards already priced today (linked today, or an earlier run), not fetched again. */
  current: number;
  fetched: number;
  failed: number;
  metals: number;
  recorded: number;
  collections: number;
}

/**
 * The daily run: every held item with a price link. Each card is fetched once (whoever holds it), stored for the day,
 * then each following item gets its market worth on its household's today and the collections that changed get their
 * balance history rebuilt.
 */
export async function runCollectiblePriceJob(): Promise<CollectibleJobResult> {
  const rows = await db
    .select({ id: collectionItems.id, accountId: collectionItems.accountId, householdId: collectionItems.householdId, pricing: collectionItems.pricing })
    .from(collectionItems)
    .where(and(isNotNull(collectionItems.pricing), isNull(collectionItems.soldOn)));
  const out: CollectibleJobResult = { items: rows.length, cards: 0, current: 0, fetched: 0, failed: 0, metals: 0, recorded: 0, collections: 0 };
  if (!rows.length) return out;
  const day = priceDay();
  const linked = rows.filter((r): r is typeof r & { pricing: ItemPricingState } => !!r.pricing);

  const metals = [...new Set(linked.flatMap((r) => (r.pricing.pricing.source === "metal" ? [r.pricing.pricing.metal] : [])))];
  const cards = [
    ...new Map(
      linked.flatMap((r) => {
        const p = r.pricing.pricing;
        return p.source === "metal" ? [] : [[`${p.source}|${p.cardId}`, { source: p.source as CardSource, cardId: p.cardId }] as const];
      }),
    ).values(),
  ];
  out.cards = cards.length;
  await ensureMarketQuotes(metals, cards.length > 0);
  out.metals = (await storeMetalPrices(db, metals, day)).length;

  // Cards already priced today (linked today) aren't fetched again; the rest oldest first.
  const fresh = new Set(
    (
      await db
        .selectDistinct({ source: collectiblePrices.source, cardId: collectiblePrices.cardId })
        .from(collectiblePrices)
        .where(eq(collectiblePrices.day, day))
    ).map((r) => `${r.source}|${r.cardId}`),
  );
  const rate = await eurUsdRate();
  const due = cards.filter((c) => !fresh.has(`${c.source}|${c.cardId}`));
  out.current = cards.length - due.length;
  for (const c of due.slice(0, CARDS_PER_RUN)) {
    try {
      const card = await fetchCard(c.source, c.cardId);
      if (card) {
        await storeCardPrices(db, card, day, rate);
        out.fetched++;
      } else out.failed++;
    } catch (err) {
      out.failed++;
      // Turned down: stop for today rather than keep asking.
      if (err instanceof CardPriceError && err.kind === "refused") break;
    }
  }

  // Worths, one collection at a time (its items locked while they're written).
  const tz = new Map((await db.select({ id: households.id, timezone: households.timezone }).from(households)).map((h) => [h.id, h.timezone]));
  const latest = await latestPrices(db, linked.map((r) => priceKey(r.pricing.pricing)), day);
  const byAccount = new Map<string, string>(linked.map((r) => [r.accountId, r.householdId]));
  for (const [accountId, householdId] of byAccount) {
    const today = todayISO(tz.get(householdId) ?? "UTC");
    const n = await db.transaction(async (tx) => {
      // The account first, then its items: the order the collection actions lock them in.
      await lockAccounts(tx, [accountId]);
      const items = await tx
        .select()
        .from(collectionItems)
        .where(and(eq(collectionItems.accountId, accountId), isNotNull(collectionItems.pricing), isNull(collectionItems.soldOn)))
        .orderBy(asc(collectionItems.id))
        .for("update");
      let changed = 0;
      for (const item of items) {
        if (!item.pricing?.follow) continue;
        const values = marketValues(itemFacts(item), item.pricing.pricing, latest.get(priceKeyString(priceKey(item.pricing.pricing))) ?? null, today);
        if (!values) continue;
        await tx.update(collectionItems).set({ values }).where(eq(collectionItems.id, item.id));
        changed++;
      }
      if (changed) await rebuildCollectionBalance(tx, accountId, today);
      return changed;
    });
    out.recorded += n;
    if (n) out.collections++;
  }
  return out;
}

