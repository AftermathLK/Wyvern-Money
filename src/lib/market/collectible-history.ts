/**
 * Stored market prices of collection items (`collectible_prices`, global, no user data): reads shared by the daily job,
 * the Collections page, alerts and the books check. Cron-safe; no network.
 */
import { and, desc, gte, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { collectiblePrices } from "@/lib/db/schema";
import { addDays, todayISO, type ISODate } from "@/lib/dates";
import { priceKeyString, type PriceDay } from "@/lib/finance/collectible-prices";

/** A stored price older than this isn't used for a new worth (a card the catalog stopped pricing). */
export const PRICE_STALE_DAYS = 4;

/** The day prices are stored under: the server's date in UTC, one for every household. */
export const priceDay = () => todayISO("UTC");

export type PriceKey = { source: string; cardId: string; variant: string };

/** Stored dollar prices of each key since `since`, newest first. */
export async function priceHistory(tx: DbOrTx, keys: PriceKey[], since: ISODate): Promise<Map<string, PriceDay[]>> {
  const out = new Map<string, PriceDay[]>();
  const unique = [...new Map(keys.map((k) => [priceKeyString(k), k])).values()];
  for (let i = 0; i < unique.length; i += 500) {
    const part = unique.slice(i, i + 500);
    const rows = await tx
      .select({ source: collectiblePrices.source, cardId: collectiblePrices.cardId, variant: collectiblePrices.variant, day: collectiblePrices.day, usdCents: collectiblePrices.usdCents })
      .from(collectiblePrices)
      .where(
        and(
          sql`(${collectiblePrices.source}, ${collectiblePrices.cardId}, ${collectiblePrices.variant}) in (${sql.join(
            part.map((k) => sql`(${k.source}, ${k.cardId}, ${k.variant})`),
            sql`, `,
          )})`,
          gte(collectiblePrices.day, since),
          isNotNull(collectiblePrices.usdCents),
        ),
      )
      .orderBy(desc(collectiblePrices.day));
    for (const r of rows) {
      const k = priceKeyString(r);
      if (!out.has(k)) out.set(k, []);
      out.get(k)!.push({ day: r.day, usdCents: r.usdCents! });
    }
  }
  return out;
}

/** The newest stored price of each key, when it isn't stale on `day`. */
export async function latestPrices(tx: DbOrTx, keys: PriceKey[], day: ISODate = priceDay()): Promise<Map<string, PriceDay>> {
  const hist = await priceHistory(tx, keys, addDays(day, -PRICE_STALE_DAYS));
  return new Map([...hist.entries()].map(([k, v]) => [k, v[0]]));
}
