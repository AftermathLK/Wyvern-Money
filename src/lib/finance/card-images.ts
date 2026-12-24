/**
 * Pictures of catalog cards, shown beside a search's matches so the person can see which one they hold (plain: browser +
 * server). A catalog's image address is kept as a short path that can only point at that catalog's own image server, and
 * the browser always loads it through this server (`/api/card-images`), never from the catalog: the catalog sees the
 * server ask for a card picture, nothing about the person.
 */
import type { CardSource } from "./collectible-prices";

export const CARD_IMAGE_SIZES = ["low", "high"] as const;
export type CardImageSize = (typeof CARD_IMAGE_SIZES)[number];

const TCGDEX_BASE = "https://assets.tcgdex.net/en/";
const SEGMENT = /^[A-Za-z0-9._-]{1,40}$/;
const SCRYFALL_URL = /^https:\/\/cards\.scryfall\.io\/[a-z_]+\/(front\/[0-9a-f]\/[0-9a-f]\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg(?:\?\d+)?$/;
const SCRYFALL_PATH = /^front\/[0-9a-f]\/[0-9a-f]\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function tcgdexPath(path: string): string | null {
  const parts = path.split("/");
  return parts.length === 3 && parts.every((p) => SEGMENT.test(p) && p !== "." && p !== "..") ? path : null;
}

/**
 * A catalog's image address as a path ("swsh/swsh3/136" for TCGdex, "front/6/d/<id>" for Scryfall), or null when it
 * isn't one of that catalog's card pictures.
 */
export function cardImagePath(source: CardSource, url: string | null | undefined): string | null {
  if (!url) return null;
  if (source === "tcgdex") return url.startsWith(TCGDEX_BASE) ? tcgdexPath(url.slice(TCGDEX_BASE.length).replace(/\/$/, "")) : null;
  return url.match(SCRYFALL_URL)?.[1] ?? null;
}

/** The address the server fetches for a path: TCGdex's 245 or 600 px WebP, Scryfall's small or normal JPEG. */
export function cardImageUrl(source: CardSource, path: string, size: CardImageSize): string | null {
  if (source === "tcgdex") return tcgdexPath(path) ? `${TCGDEX_BASE}${path}/${size}.webp` : null;
  return SCRYFALL_PATH.test(path) ? `https://cards.scryfall.io/${size === "high" ? "normal" : "small"}/${path}.jpg` : null;
}

export const isCardImageSize = (v: unknown): v is CardImageSize => (CARD_IMAGE_SIZES as readonly unknown[]).includes(v);

/** A picture's type by its first bytes: WebP, JPEG or PNG, else null (anything else isn't passed on). */
export function sniffCardImage(b: Uint8Array): "image/webp" | "image/jpeg" | "image/png" | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x);
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  return null;
}

/** Where the browser loads a card picture: this server's pass-through. */
export function cardImageSrc(source: CardSource, path: string, size: CardImageSize = "low"): string {
  return `/api/card-images?s=${source}&p=${encodeURIComponent(path)}&v=${size}`;
}
