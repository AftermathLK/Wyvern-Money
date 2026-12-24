/**
 * Market prices for collection items: plain rules shared by the browser, the server and the daily job.
 *
 * An item can follow a card's market price (TCGdex for Pokémon: TCGplayer in USD, else Cardmarket in EUR; Scryfall
 * for Magic) or a precious metal's price (COMEX front-month futures from the quotes job, which track spot closely)
 * times its fine weight. The price of one is whole cents; the item's worth is that × its quantity, so a part sale
 * shares it exactly. A new worth is recorded only when it moves 1% and 10¢ or more from what's recorded, so the chart
 * follows the market without a row for every cent.
 */
import { z } from "zod";
import type { ISODate } from "@/lib/dates";
import { toCents, type Cents } from "@/lib/money";
import { COLLECTION_LIMITS, normalizeValues, type ItemFacts, type ItemValue } from "./collections";

export const METALS = ["gold", "silver", "platinum", "palladium"] as const;
export type Metal = (typeof METALS)[number];
export const METAL_LABELS: Record<Metal, string> = { gold: "Gold", silver: "Silver", platinum: "Platinum", palladium: "Palladium" };
/** Yahoo symbols of the front-month COMEX/NYMEX futures (Yahoo has no spot symbols). */
export const METAL_SYMBOLS: Record<Metal, string> = { gold: "GC=F", silver: "SI=F", platinum: "PL=F", palladium: "PA=F" };
/** Euros to dollars, for Cardmarket prices when TCGplayer has none. */
export const EUR_USD_SYMBOL = "EURUSD=X";

export const CARD_SOURCES = ["tcgdex", "scryfall"] as const;
export type CardSource = (typeof CARD_SOURCES)[number];
export const CARD_SOURCE_LABELS: Record<CardSource, string> = { tcgdex: "Pokémon (TCGdex)", scryfall: "Magic (Scryfall)" };

/** Grams in a troy ounce, as 0.1 µg: 31.1034768 g. */
const TROY_OUNCE_DECIGRAM_MICRO = 311_034_768n;

export type ItemPricing =
  | {
      source: "metal";
      metal: Metal;
      /** As typed: weight of one, its unit and its purity (0.999, 90%). */
      weight: string;
      unit: "oz" | "g";
      purity: string;
      /** Pure metal in one, in millionths of a troy ounce. */
      fineOzMicro: number;
    }
  | { source: CardSource; cardId: string; variant: string; /** "Furret · Darkness Ablaze 136 · Reverse holofoil" */ label: string };

export interface ItemPricingState {
  pricing: ItemPricing;
  /** The daily job records the market worth (else the price is only shown). */
  follow: boolean;
}

/** One person's alert on the price of one: at or above `above`, at or below `below` (cents; either may be null). */
export interface ItemAlert {
  userId: string;
  above: Cents | null;
  below: Cents | null;
  /** Crossings count from the day after this. */
  setOn: ISODate;
}

/**
 * A stored price on a day (`collectible_prices`): a card printing's, in dollars (Cardmarket's euros converted at
 * that day's rate when TCGplayer or Scryfall has no dollar price), or a metal's per troy ounce.
 */
export interface PriceDay {
  day: ISODate;
  usdCents: Cents;
}

/** Where an item's price is stored in `collectible_prices`: (source, card id, variant). */
export function priceKey(p: ItemPricing): { source: string; cardId: string; variant: string } {
  return p.source === "metal" ? { source: "metal", cardId: p.metal, variant: METAL_VARIANT } : { source: p.source, cardId: p.cardId, variant: p.variant };
}
export const METAL_VARIANT = "oz";
export const priceKeyString = (k: { source: string; cardId: string; variant: string }) => `${k.source}|${k.cardId}|${k.variant}`;

/** The price of one from a stored price: a card's as stored, a metal's × the item's fine weight. */
export const unitFrom = (p: ItemPricing, stored: Cents): Cents => (p.source === "metal" ? metalUnitCents(stored, p.fineOzMicro) : stored);

export class PricingInputError extends Error {}

/** A decimal string → an integer at `scale` decimals (half up past it); null when it isn't a plain number. */
export function decimalToScaled(raw: string, scale: number): bigint | null {
  const s = raw.trim().replace(/,/g, "");
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const frac = (m[2] ?? "").padEnd(scale + 1, "0");
  const whole = BigInt((m[1] || "0") + frac.slice(0, scale));
  return frac[scale] >= "5" ? whole + 1n : whole;
}

/** Purity as typed: a fraction (.999, 0.9167), a percent (90%) or a fineness (999, 916.7) → parts per million. */
export function parsePurity(raw: string): number {
  const s = raw.trim();
  if (!s) throw new PricingInputError("Purity: enter it like 0.999 or 90%.");
  let ppm: bigint | null;
  if (s.endsWith("%")) ppm = decimalToScaled(s.slice(0, -1), 4);
  else {
    const n = decimalToScaled(s, 6);
    if (n === null) ppm = null;
    else if (n <= 1_000_000n) ppm = n; // a fraction of one
    else ppm = decimalToScaled(s, 3); // a fineness out of 1000
  }
  if (ppm === null || ppm <= 0n || ppm > 1_000_000n) throw new PricingInputError("Purity: enter it like 0.999 or 90%.");
  return Number(ppm);
}

/** Fine weight of one, in millionths of a troy ounce: weight × purity, grams converted. */
export function fineOunceMicro(weight: string, unit: "oz" | "g", purityPpm: number): number {
  const micro = decimalToScaled(weight, 6);
  if (micro === null || micro <= 0n) throw new PricingInputError("Weight: enter it like 1 or 31.1.");
  // oz: µoz × ppm / 1e6; g: µg × ppm × 10 / 311034768 (= µg ÷ 31.1034768 g per oz × 1e6 µoz per oz ÷ 1e6 µg per g).
  const num = unit === "oz" ? micro * BigInt(purityPpm) : micro * BigInt(purityPpm) * 10n;
  const den = unit === "oz" ? 1_000_000n : TROY_OUNCE_DECIGRAM_MICRO;
  const out = halfUp(num, den);
  if (out <= 0n) throw new PricingInputError("That weighs too little to price.");
  if (out > 100_000_000_000n) throw new PricingInputError("Weight is over the limit.");
  return Number(out);
}

function halfUp(num: bigint, den: bigint): bigint {
  return (num * 2n + den) / (den * 2n);
}

/** A metal's price per troy ounce (a quote, a decimal string) → whole cents, half up; null when not above zero. */
export function spotCents(price: string): Cents | null {
  const c = decimalToScaled(price, 2);
  return c === null || c <= 0n || c > BigInt(Number.MAX_SAFE_INTEGER) ? null : toCents(c);
}

/** One metal item's price: the price per troy ounce × its fine weight, half up to the cent. */
export const metalUnitCents = (ounceCents: Cents, fineOzMicro: number): Cents => toCents(halfUp(BigInt(toCents(ounceCents)) * BigInt(fineOzMicro), 1_000_000n));

/** A card's price of one in dollars: its USD price, else its EUR price × the EUR/USD rate (a decimal string), half up. */
export function cardUnitCents(price: { usdCents: Cents | null; eurCents: Cents | null }, eurUsd: string | null): Cents | null {
  if (price.usdCents !== null && price.usdCents > 0) return Number.isSafeInteger(price.usdCents) ? price.usdCents : null;
  if (price.eurCents === null || !Number.isSafeInteger(price.eurCents) || price.eurCents <= 0 || !eurUsd) return null;
  const rate = decimalToScaled(eurUsd, 6);
  if (rate === null || rate <= 0n) return null;
  const converted = halfUp(BigInt(price.eurCents) * rate, 1_000_000n);
  return converted > BigInt(Number.MAX_SAFE_INTEGER) ? null : toCents(converted);
}

/** The item's market worth: the price of one × the quantity (exact, so a part sale shares it without a remainder). */
export const marketWorth = (unitCents: Cents, quantity: number): Cents => unitCents * quantity;

/** A move this small from the recorded worth isn't recorded: under 1% or under 10¢. */
export const RECORD_MIN_CENTS = 10;

/** Record a new market worth when there's none yet or it's 1% and 10¢ or more away from the recorded one. */
export function shouldRecord(current: Cents | null, next: Cents): boolean {
  if (current === null) return true;
  const move = Math.abs(next - current);
  return move >= RECORD_MIN_CENTS && move * 100 >= Math.abs(current);
}

/**
 * The item's values with the market worth on `today` added (from the newest stored price), or null when nothing
 * changes: a sold item, no price, the same price already recorded, or a move too small to record. `force` (linking
 * a price) records any change. A recorded worth counted for another quantity is always replaced.
 */
export function marketValues(item: ItemFacts, pricing: ItemPricing, latest: PriceDay | null, today: ISODate, force = false): ItemValue[] | null {
  if (!latest || item.soldOn || today < item.boughtOn) return null;
  const per = unitFrom(pricing, latest.usdCents);
  const cents = marketWorth(per, item.quantity);
  let current: ItemValue | null = null;
  for (const v of item.values) if (v.on <= today) current = v;
  const m = current?.market;
  if (m && m.qty === item.quantity && m.per === per) return null;
  const record = force || !m || m.qty !== item.quantity || shouldRecord(current!.cents, cents);
  if (!record) return null;
  const market = { per, qty: item.quantity, day: latest.day, key: priceKeyString(priceKey(pricing)), ...(pricing.source === "metal" ? { fine: pricing.fineOzMicro } : {}) };
  let values = normalizeValues([...item.values, { on: today, cents, market }], item.boughtOn, null);
  if (values.length > COLLECTION_LIMITS.values) values = values.slice(-COLLECTION_LIMITS.values);
  return values;
}

/**
 * Which way the price of one crossed the alert between the two newest prices: "above" when the newer is at or over
 * `above` and the older was under it, "below" likewise; only for prices from after the day the alert was set.
 */
export function alertCrossing(alert: ItemAlert, older: { day: ISODate; cents: Cents } | null, newer: { day: ISODate; cents: Cents } | null): "above" | "below" | null {
  if (!older || !newer || newer.day <= alert.setOn || newer.day <= older.day) return null;
  if (alert.above !== null && newer.cents >= alert.above && older.cents < alert.above) return "above";
  if (alert.below !== null && newer.cents <= alert.below && older.cents > alert.below) return "below";
  return null;
}

// --- Card printings -----------------------------------------------------------------------------------

/** TCGdex's TCGplayer printing keys and how they read. */
const TCGDEX_VARIANT_LABELS: Record<string, string> = {
  normal: "Normal",
  holofoil: "Holofoil",
  "reverse-holofoil": "Reverse holofoil",
  "1st-edition": "1st edition",
  "1st-edition-holofoil": "1st edition holofoil",
  "1st-edition-normal": "1st edition",
  unlimited: "Unlimited",
  "unlimited-holofoil": "Unlimited holofoil",
};
export const SCRYFALL_FINISHES = ["nonfoil", "foil", "etched"] as const;
const SCRYFALL_LABELS: Record<string, string> = { nonfoil: "Non-foil", foil: "Foil", etched: "Etched foil" };

export function variantLabel(source: CardSource, variant: string): string {
  const table = source === "tcgdex" ? TCGDEX_VARIANT_LABELS : SCRYFALL_LABELS;
  return table[variant] ?? variant.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** Cardmarket's figure for a TCGdex printing: holo and reverse printings use its holo trend. */
export const cardmarketKeyFor = (variant: string): "trend" | "trend-holo" => (/holo|reverse/.test(variant) ? "trend-holo" : "trend");

// --- Typed pricing (forms and actions) ---------------------------------------------------------------------

const cardId = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/);
export const pricingInputSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("metal"), metal: z.enum(METALS), weight: z.string().max(20), unit: z.enum(["oz", "g"]), purity: z.string().max(12) }),
  z.object({ source: z.literal("tcgdex"), cardId, variant: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/) }),
  z.object({ source: z.literal("scryfall"), cardId: z.uuid(), variant: z.enum(SCRYFALL_FINISHES) }),
]);
export type PricingInput = z.input<typeof pricingInputSchema>;

/** A card printing as typed input (the server checks the printing against the catalog). */
export const cardPricingInput = (source: CardSource, cardId: string, variant: string) => ({ source, cardId, variant }) as PricingInput;

/** A stored link as typed input again (to switch following on or off). */
export function pricingInputOf(p: ItemPricing): PricingInput {
  return p.source === "metal" ? { source: "metal", metal: p.metal, weight: p.weight, unit: p.unit, purity: p.purity } : cardPricingInput(p.source, p.cardId, p.variant);
}

/** Money typed for an alert: whole cents, above zero. Empty = no limit that way. */
export const alertInputSchema = z.object({ above: z.string().max(32).default(""), below: z.string().max(32).default("") });
