/**
 * Card prices from free public catalogs (cron-safe: no `server-only`): TCGdex for Pokémon (TCGplayer's market price in
 * USD and Cardmarket's trend in EUR, per printing) and Scryfall for Magic (USD and EUR per finish). Only a card's name,
 * number, set code or catalog id is sent; no key, no account, nothing about the household. Answers are checked with zod; errors
 * are kinds, never the service's own text. Calls are spaced (Scryfall asks for at most ~10 a second, 2 for searches).
 */
import { z } from "zod";
import type { DbOrTx } from "@/lib/db";
import { collectiblePrices } from "@/lib/db/schema";
import type { ISODate } from "@/lib/dates";
import { cardNumberKey, normalizeSetCode, numberSpellings, officialCount, parsePrintedNumber, type PrintedNumber } from "@/lib/finance/card-scan";
import { nameSimilarity } from "@/lib/finance/card-text";
import { cardImagePath, cardImageUrl, sniffCardImage, type CardImageSize } from "@/lib/finance/card-images";
import { cardmarketKeyFor, cardUnitCents, decimalToScaled, type CardSource } from "@/lib/finance/collectible-prices";
import type { Cents } from "@/lib/money";

const USER_AGENT = "WyvernMoney/1.0 (self-hosted household finance)";
const TIMEOUT_MS = 15_000;
const TCGDEX = "https://api.tcgdex.net/v2/en";
const SCRYFALL = "https://api.scryfall.com";

export type CardPriceErrorKind = "network" | "refused" | "answer";
export const CARD_PRICE_ERROR_TEXT: Record<CardPriceErrorKind, string> = {
  network: "The price service couldn't be reached. Try again later.",
  refused: "The price service turned the request down. Try again later.",
  answer: "The price service answered in a way Wyvern Money doesn't understand.",
};
export class CardPriceError extends Error {
  constructor(readonly kind: CardPriceErrorKind) {
    super(CARD_PRICE_ERROR_TEXT[kind]);
  }
}

const lastCall = new Map<string, number>();
async function spaced(host: string, gapMs: number) {
  const wait = (lastCall.get(host) ?? 0) + gapMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall.set(host, Date.now());
}

/** GET a JSON answer; null for 404 (no such card, or a search with no match). */
async function getJson(url: string, gapMs: number, fetchImpl: typeof fetch): Promise<unknown | null> {
  await spaced(new URL(url).host, gapMs);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new CardPriceError("network");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new CardPriceError(res.status === 429 || res.status === 403 ? "refused" : "network");
  try {
    return await res.json();
  } catch {
    throw new CardPriceError("answer");
  }
}

/** Dollars or euros as a JSON number or string → whole cents (half up); null when absent or not above zero. */
function cents(v: unknown): Cents | null {
  if (v === null || v === undefined) return null;
  const n = decimalToScaled(String(v), 2);
  if (n === null || n <= 0n || n > 100_000_000n) return null;
  return Number(n);
}

export interface CardPrices {
  source: CardSource;
  cardId: string;
  name: string;
  setName: string;
  number: string;
  /** Printing → its prices. */
  prices: Record<string, { usdCents: Cents | null; eurCents: Cents | null }>;
}

export interface CardHit {
  source: CardSource;
  cardId: string;
  name: string;
  setName: string;
  number: string;
  /** The card's picture as a path for `/api/card-images` (`cardImagePath`), null when the catalog has none. */
  image: string | null;
  /** A photo's search found it by the number and set count, or set code, printed on the card. */
  exact?: boolean;
}

// --- TCGdex (Pokémon) ---------------------------------------------------------------------------------

const tcgdexCard = z.object({
  id: z.string(),
  localId: z.union([z.string(), z.number()]).transform(String),
  name: z.string(),
  image: z.string().nullish(),
  set: z.object({ id: z.string(), name: z.string() }),
  variants: z.record(z.string(), z.boolean().nullish()).nullish(),
  pricing: z
    .object({
      tcgplayer: z.record(z.string(), z.unknown()).nullish(),
      cardmarket: z.record(z.string(), z.unknown()).nullish(),
    })
    .nullish(),
});
const tcgdexBrief = z.array(
  z.object({ id: z.string(), localId: z.union([z.string(), z.number()]).transform(String), name: z.string(), image: z.string().nullish() }),
);
const tcgdexSets = z.array(z.object({ id: z.string(), name: z.string(), cardCount: z.object({ official: z.number().nullish() }).nullish() }));

/** Printings TCGdex lists when TCGplayer has none (its own variant flags). */
const TCGDEX_FLAGS: Record<string, string> = { normal: "normal", holo: "holofoil", reverse: "reverse-holofoil", firstEdition: "1st-edition" };

export async function fetchTcgdexCard(cardId: string, fetchImpl: typeof fetch = fetch): Promise<CardPrices | null> {
  const raw = await getJson(`${TCGDEX}/cards/${encodeURIComponent(cardId)}`, 120, fetchImpl);
  if (raw === null) return null;
  const parsed = tcgdexCard.safeParse(raw);
  if (!parsed.success) throw new CardPriceError("answer");
  const c = parsed.data;
  const tcg = c.pricing?.tcgplayer ?? {};
  const cm = c.pricing?.cardmarket ?? {};
  const variants = new Set<string>();
  for (const [k, v] of Object.entries(tcg)) if (v && typeof v === "object" && "marketPrice" in v) variants.add(k);
  if (!variants.size) for (const [flag, on] of Object.entries(c.variants ?? {})) if (on && TCGDEX_FLAGS[flag]) variants.add(TCGDEX_FLAGS[flag]);
  if (!variants.size) variants.add("normal");
  const prices: CardPrices["prices"] = {};
  for (const v of variants) {
    const t = tcg[v] as { marketPrice?: unknown } | undefined;
    prices[v] = { usdCents: cents(t?.marketPrice), eurCents: cents(cm[cardmarketKeyFor(v)]) };
  }
  return { source: "tcgdex", cardId: c.id, name: c.name, setName: c.set.name, number: c.localId, prices };
}

let setNames: { at: number; byId: Map<string, string>; order: Map<string, number>; official: Map<string, number> } | null = null;
async function tcgdexSetNames(fetchImpl: typeof fetch) {
  if (setNames && Date.now() - setNames.at < 24 * 60 * 60 * 1000) return setNames;
  const parsed = tcgdexSets.safeParse(await getJson(`${TCGDEX}/sets`, 120, fetchImpl));
  if (!parsed.success) throw new CardPriceError("answer");
  setNames = {
    at: Date.now(),
    byId: new Map(parsed.data.map((s) => [s.id, s.name])),
    order: new Map(parsed.data.map((s, i) => [s.id, i])),
    official: new Map(parsed.data.flatMap((s) => (s.cardCount?.official ? [[s.id, s.cardCount.official] as const] : []))),
  };
  return setNames;
}


/** TCGdex also lists Pokémon TCG Pocket's cards (series "tcgp"): a phone game's, never a card anyone holds. */
const isPocketCard = (image: string | null | undefined) => !!cardImagePath("tcgdex", image)?.startsWith("tcgp/");

export async function searchTcgdex(name: string, number: string, fetchImpl: typeof fetch = fetch): Promise<CardHit[]> {
  const raw = await getJson(`${TCGDEX}/cards?name=${encodeURIComponent(name)}`, 120, fetchImpl);
  if (raw === null) return [];
  const parsed = tcgdexBrief.safeParse(raw);
  if (!parsed.success) throw new CardPriceError("answer");
  const sets = await tcgdexSetNames(fetchImpl);
  const want = number.trim() ? cardNumberKey(number) : null;
  const setOf = (id: string) => id.slice(0, id.lastIndexOf("-"));
  return parsed.data
    .filter((c) => !isPocketCard(c.image) && (!want || cardNumberKey(c.localId) === want))
    .sort((a, b) => (sets.order.get(setOf(b.id)) ?? -1) - (sets.order.get(setOf(a.id)) ?? -1))
    .slice(0, 20)
    .map((c) => ({
      source: "tcgdex",
      cardId: c.id,
      name: c.name,
      setName: sets.byId.get(setOf(c.id)) ?? setOf(c.id),
      number: c.localId,
      image: cardImagePath("tcgdex", c.image),
    }));
}

/** Sets whose count matches a printed "123/182" are looked at, newest first, at most this many. */
const MAX_SETS_BY_COUNT = 6;

/**
 * A Pokémon card by the number printed on it: the sets whose official count is the number after the slash (usually
 * one or two), then the card with that number in each (spelled as printed, without leading zeros, or zero-padded).
 */
export async function findTcgdexByNumber(printed: PrintedNumber, fetchImpl: typeof fetch = fetch): Promise<CardHit[]> {
  const count = officialCount(printed.total);
  if (count === null) return [];
  const sets = await tcgdexSetNames(fetchImpl);
  const candidates = [...sets.official]
    .filter(([, n]) => n === count)
    .map(([id]) => id)
    .sort((a, b) => (sets.order.get(b) ?? -1) - (sets.order.get(a) ?? -1))
    .slice(0, MAX_SETS_BY_COUNT);
  const hits: CardHit[] = [];
  for (const setId of candidates) {
    for (const spelling of numberSpellings(printed)) {
      const raw = await getJson(`${TCGDEX}/sets/${encodeURIComponent(setId)}/${encodeURIComponent(spelling)}`, 120, fetchImpl);
      if (raw === null) continue;
      const parsed = tcgdexCard.safeParse(raw);
      if (!parsed.success) throw new CardPriceError("answer");
      const c = parsed.data;
      if (!isPocketCard(c.image)) hits.push({ source: "tcgdex", cardId: c.id, name: c.name, setName: c.set.name, number: c.localId, image: cardImagePath("tcgdex", c.image) });
      break;
    }
  }
  return hits;
}

// --- Scryfall (Magic) -----------------------------------------------------------------------------------

const scryfallCard = z.object({
  id: z.uuid(),
  name: z.string(),
  set_name: z.string(),
  collector_number: z.string(),
  finishes: z.array(z.string()).nullish(),
  prices: z.record(z.string(), z.string().nullish()).nullish(),
  image_uris: z.object({ small: z.string().nullish() }).nullish(),
  card_faces: z.array(z.object({ image_uris: z.object({ small: z.string().nullish() }).nullish() })).nullish(),
});
/** A Scryfall card's picture: its own, else its front face's (a double-faced card). */
const scryfallImage = (c: z.infer<typeof scryfallCard>) => cardImagePath("scryfall", c.image_uris?.small ?? c.card_faces?.[0]?.image_uris?.small);
const scryfallList = z.object({ data: z.array(scryfallCard) });
const FINISH_PRICES: Record<string, [string, string | null]> = { nonfoil: ["usd", "eur"], foil: ["usd_foil", "eur_foil"], etched: ["usd_etched", null] };

function scryfallPrices(c: z.infer<typeof scryfallCard>): CardPrices {
  const prices: CardPrices["prices"] = {};
  for (const f of c.finishes?.length ? c.finishes : ["nonfoil"]) {
    const keys = FINISH_PRICES[f];
    if (!keys) continue;
    prices[f] = { usdCents: cents(c.prices?.[keys[0]]), eurCents: keys[1] ? cents(c.prices?.[keys[1]]) : null };
  }
  return { source: "scryfall", cardId: c.id, name: c.name, setName: c.set_name, number: c.collector_number, prices };
}

export async function fetchScryfallCard(cardId: string, fetchImpl: typeof fetch = fetch): Promise<CardPrices | null> {
  const raw = await getJson(`${SCRYFALL}/cards/${encodeURIComponent(cardId)}`, 120, fetchImpl);
  if (raw === null) return null;
  const parsed = scryfallCard.safeParse(raw);
  if (!parsed.success) throw new CardPriceError("answer");
  return scryfallPrices(parsed.data);
}

export async function searchScryfall(name: string, number: string, fetchImpl: typeof fetch = fetch): Promise<CardHit[]> {
  // A quoted name (its own quotes taken out) and, when typed, the collector number.
  const words = name.replace(/["\\]/g, " ").trim();
  const num = number.trim().split("/")[0].replace(/[^\w★-]/g, "");
  const q = `"${words}"${num ? ` cn:${num}` : ""}`;
  const raw = await getJson(`${SCRYFALL}/cards/search?unique=prints&order=released&dir=desc&q=${encodeURIComponent(q)}`, 500, fetchImpl);
  if (raw === null) return [];
  const parsed = scryfallList.safeParse(raw);
  if (!parsed.success) throw new CardPriceError("answer");
  return parsed.data.data
    .slice(0, 20)
    .map((c) => ({ source: "scryfall", cardId: c.id, name: c.name, setName: c.set_name, number: c.collector_number, image: scryfallImage(c) }));
}

/** A Magic card by the set code and collector number printed at its bottom ("MOM", "0123" → March of the Machine 123). */
export async function findScryfallBySet(code: string, printed: PrintedNumber, fetchImpl: typeof fetch = fetch): Promise<CardHit | null> {
  for (const spelling of numberSpellings({ number: printed.number, total: null })) {
    const raw = await getJson(`${SCRYFALL}/cards/${encodeURIComponent(code.toLowerCase())}/${encodeURIComponent(spelling.toLowerCase())}`, 120, fetchImpl);
    if (raw === null) continue;
    const parsed = scryfallCard.safeParse(raw);
    if (!parsed.success) throw new CardPriceError("answer");
    const c = parsed.data;
    return { source: "scryfall", cardId: c.id, name: c.name, setName: c.set_name, number: c.collector_number, image: scryfallImage(c) };
  }
  return null;
}

// --- Both --------------------------------------------------------------------------------------------------

export const fetchCard = (source: CardSource, cardId: string, fetchImpl: typeof fetch = fetch) =>
  source === "tcgdex" ? fetchTcgdexCard(cardId, fetchImpl) : fetchScryfallCard(cardId, fetchImpl);

export const searchCards = (source: CardSource, name: string, number: string, fetchImpl: typeof fetch = fetch) =>
  source === "tcgdex" ? searchTcgdex(name, number, fetchImpl) : searchScryfall(name, number, fetchImpl);

// --- Card pictures -----------------------------------------------------------------------------------------

/** The largest picture passed on (TCGdex's large WebP is about 100 KB, Scryfall's normal JPEG about 70 KB). */
const IMAGE_MAX_BYTES = 1_500_000;

/** A response's body, or null once it passes `max` bytes (the rest isn't read). */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    return all.length > max ? null : all;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * A card's picture from its catalog's own image server (only addresses `cardImageUrl` builds from a checked path); null
 * when the catalog has none. Redirects refused, 15 s, at most 1.5 MB, typed by its bytes (WebP, JPEG or PNG).
 */
export async function fetchCardImage(
  source: CardSource,
  path: string,
  size: CardImageSize,
  fetchImpl: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; type: string } | null> {
  const url = cardImageUrl(source, path, size);
  if (!url) return null;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "image/webp,image/jpeg,image/png" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new CardPriceError("network");
  }
  // A missing picture: 404, or 403 from a storage bucket that doesn't say which.
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new CardPriceError(res.status === 429 ? "refused" : "network");
  if (Number(res.headers.get("content-length") ?? 0) > IMAGE_MAX_BYTES) throw new CardPriceError("answer");
  let bytes: Uint8Array | null;
  try {
    bytes = await readCapped(res, IMAGE_MAX_BYTES);
  } catch {
    throw new CardPriceError("network");
  }
  const type = bytes ? sniffCardImage(bytes) : null;
  if (!bytes || !type) throw new CardPriceError("answer");
  return { bytes, type };
}

export interface CardQuery {
  source: CardSource;
  name: string;
  /** As printed: "123/182", "0123". */
  number: string;
  /** Magic: the set code printed beside the number. */
  setCode: string;
}

/**
 * Find a card from what's printed on it. Magic: set code + number first (an exact card), else by name. Pokémon: by
 * name (and number), else, or when the name finds nothing, by number and the set's count. `cardQueryProblem` says
 * when a query has too little to go on.
 */
export async function findCards(q: CardQuery, fetchImpl: typeof fetch = fetch): Promise<CardHit[]> {
  const name = q.name.trim();
  const printed = parsePrintedNumber(q.number);
  if (q.source === "scryfall") {
    const code = normalizeSetCode(q.setCode);
    if (code && printed) {
      const hit = await findScryfallBySet(code, printed, fetchImpl);
      if (hit) return [hit];
    }
    return name.length >= 2 ? searchScryfall(name, q.number, fetchImpl) : [];
  }
  if (name.length >= 2) {
    const hits = await searchTcgdex(name, q.number, fetchImpl);
    if (hits.length || !printed) return hits;
  }
  return printed ? findTcgdexByNumber(printed, fetchImpl) : [];
}

/** A Magic card whose name is close to `name` (Scryfall's fuzzy match: a misread letter or two), else null. */
async function fuzzyScryfall(name: string, fetchImpl: typeof fetch): Promise<CardHit | null> {
  const raw = await getJson(`${SCRYFALL}/cards/named?fuzzy=${encodeURIComponent(name)}`, 120, fetchImpl);
  if (raw === null) return null;
  const parsed = scryfallCard.safeParse(raw);
  if (!parsed.success) throw new CardPriceError("answer");
  const c = parsed.data;
  return { source: "scryfall", cardId: c.id, name: c.name, setName: c.set_name, number: c.collector_number, image: scryfallImage(c) };
}

/** The longest word of a name, when it has more than one ("Radiant Charizard" → "Charizard"), else null. */
function longestWord(name: string): string | null {
  const words = name.split(/\s+/).filter((w) => w.replace(/[^\p{L}]/gu, "").length >= 3);
  if (words.length < 2) return null;
  return words.reduce((a, b) => (b.length > a.length ? b : a));
}

/** What a card photo was read as (`CardReading` without its other words), as the search takes it. */
export interface PhotoQuery {
  source: CardSource | null;
  name: string;
  number: string;
  setCode: string;
}

async function tcgdexFromPhoto(q: PhotoQuery, fetchImpl: typeof fetch): Promise<CardHit[]> {
  const printed = parsePrintedNumber(q.number);
  const found = new Map<string, CardHit>();
  const add = (hits: CardHit[]) => hits.forEach((h) => found.has(h.cardId) || found.set(h.cardId, h));
  if (printed?.total) add((await findTcgdexByNumber(printed, fetchImpl)).map((h) => ({ ...h, exact: true })));
  const name = q.name.trim();
  if (name.length >= 2) {
    let byName = q.number ? await searchTcgdex(name, q.number, fetchImpl) : [];
    if (!byName.length) byName = await searchTcgdex(name, "", fetchImpl);
    const word = byName.length ? null : longestWord(name);
    if (word) byName = await searchTcgdex(word, "", fetchImpl);
    add(byName);
  }
  return [...found.values()];
}

async function scryfallFromPhoto(q: PhotoQuery, fetchImpl: typeof fetch): Promise<CardHit[]> {
  const printed = parsePrintedNumber(q.number);
  const code = normalizeSetCode(q.setCode);
  const name = q.name.trim();
  const set = code && printed ? await findScryfallBySet(code, printed, fetchImpl) : null;
  const bySet = set && { ...set, exact: true };
  // The set and number name one card exactly; the name is searched too when it doesn't look like that card's.
  if (bySet && (name.length < 2 || nameSimilarity(bySet.name, name) >= 0.8)) return [bySet];
  const found = new Map<string, CardHit>();
  if (bySet) found.set(bySet.cardId, bySet);
  if (name.length >= 2) {
    let byName = q.number ? await searchScryfall(name, q.number, fetchImpl) : [];
    if (!byName.length) byName = await searchScryfall(name, "", fetchImpl);
    if (!byName.length) {
      const near = await fuzzyScryfall(name, fetchImpl);
      if (near) {
        const prints = await searchScryfall(near.name, "", fetchImpl);
        byName = prints.length ? prints : [near];
      }
    }
    byName.forEach((h) => found.has(h.cardId) || found.set(h.cardId, h));
  }
  return [...found.values()];
}

/**
 * The catalog's cards for what a photo was read as: Pokémon by the number and the set's count and by name (the whole
 * name, else its longest word), Magic by set code and number and by name (Scryfall's fuzzy match when the name as
 * read finds nothing). The other game's catalog is tried when the one the card points to finds nothing (a game told
 * from a few words can be wrong). Unordered: `rankCardHits`
 * orders them by what was read. Only the name, number and set code are sent.
 */
export async function findCardsFromPhoto(q: PhotoQuery, fetchImpl: typeof fetch = fetch): Promise<{ source: CardSource; hits: CardHit[] }> {
  const first: CardSource = q.source ?? (normalizeSetCode(q.setCode) ? "scryfall" : "tcgdex");
  const order: CardSource[] = [first, first === "tcgdex" ? "scryfall" : "tcgdex"];
  let last: { source: CardSource; hits: CardHit[] } = { source: order[0], hits: [] };
  for (const source of order) {
    last = { source, hits: source === "scryfall" ? await scryfallFromPhoto(q, fetchImpl) : await tcgdexFromPhoto(q, fetchImpl) };
    if (last.hits.length) break;
  }
  if (!last.hits.length) last.source = order[0];
  return last;
}

/**
 * Store a card's prices for `day` (one row per printing; a later fetch the same day replaces them). The dollar price
 * is the catalog's, else its euro price at `eurUsd` (none without a rate).
 */
export async function storeCardPrices(tx: DbOrTx, card: CardPrices, day: ISODate, eurUsd: string | null): Promise<void> {
  for (const [variant, p] of Object.entries(card.prices)) {
    const row = { source: card.source, cardId: card.cardId, variant, day, usdCents: cardUnitCents(p, eurUsd), eurCents: p.eurCents, fetchedAt: new Date() };
    await tx
      .insert(collectiblePrices)
      .values(row)
      .onConflictDoUpdate({ target: [collectiblePrices.source, collectiblePrices.cardId, collectiblePrices.variant, collectiblePrices.day], set: row });
  }
}

