/**
 * What a photo of a trading card says (plain: browser + server, no network). The browser reads the photo with OCR on
 * the device (`src/lib/import/card-ocr.ts`); this turns the lines it found into what the card search needs: the name
 * (the largest words near the top), the number printed at the bottom ("136/189", a promo's "SWSH050", Magic's "0123"
 * with its set code) and which game the text points to. `rankCardHits` then orders the catalog's matches by how well
 * they fit what was read. The person always picks the card: a reading only fills in the search.
 */
import { cardNumberKey, normalizeSetCode } from "./card-scan";
import type { CardSource } from "./collectible-prices";

export interface OcrWord {
  text: string;
  /** 0-100, as the OCR engine gives it. */
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface OcrLine {
  words: OcrWord[];
}

export interface CardReading {
  /** The catalog the text points to (Pokémon: TCGdex, Magic: Scryfall), when it does. */
  source: CardSource | null;
  /** The card's name as read, "" when none. */
  name: string;
  /** Other large words read on the card, for ordering the matches. */
  words: string[];
  /** As printed: "136/189", "TG05/TG30", "SWSH050", "0123"; "" when none. */
  number: string;
  /** Magic's set code ("MOM"), else "". */
  setCode: string;
}

export const EMPTY_READING: CardReading = { source: null, name: "", words: [], number: "", setCode: "" };

/** Words seen in a name's line that aren't the name: stage labels, hit points, card kinds. */
const STOP = new Set([
  "basic",
  "stage",
  "stage1",
  "stage2",
  "evolves",
  "from",
  "hp",
  "trainer",
  "item",
  "supporter",
  "stadium",
  "tool",
  "pokemon",
  "pokémon",
  "ability",
  "weakness",
  "resistance",
  "retreat",
  "illus",
]);
/** Endings of Pokémon names that may stand alone in the name's line ("Pikachu V", "Charizard ex"). */
const SUFFIXES = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "prime", "legend", "lv.x"]);

/** Least confidence for a word to count, and for one to be part of a name. */
const MIN_CONFIDENCE = 40;
const NAME_CONFIDENCE = 55;
/** The name is looked for in this top share of the text found (the card's top, whatever is around it in the photo). */
const TOP_ZONE = 0.3;

const height = (w: OcrWord) => Math.max(0, w.y1 - w.y0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** A word cut down to its letters and the marks names use (apostrophes, dots, hyphens); "" when it isn't one. */
function nameWord(raw: string): string {
  const t = raw.replace(/^[^\p{L}]+/u, "").replace(/[^\p{L}.'’-]+$/u, "").replace(/[.'’-]+$/u, (m) => (m === "." ? "." : ""));
  const letters = t.match(/\p{L}/gu)?.length ?? 0;
  const rest = t.replace(/[.'’-]/g, "").length;
  // One letter alone is a mana or energy symbol read as a letter, unless it's an ending ("Pikachu V").
  if (!rest || letters / rest < 0.8 || (letters < 2 && !SUFFIXES.has(t.toLowerCase()))) return "";
  return t.replace(/’/g, "'");
}
const isStop = (w: string) => STOP.has(w.toLowerCase().replace(/[^\p{L}0-9]/gu, ""));
const isSuffix = (w: string) => SUFFIXES.has(w.toLowerCase());
/** A word that can carry a name on its own: three letters or more, not a label or an ending. */
const isCore = (w: string) => w.replace(/[^\p{L}]/gu, "").length >= 3 && !isStop(w) && !isSuffix(w);

/** Letters and digits in lower case, accents dropped ("Flabébé" → "flabebe"), single spaces. */
export function foldName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// --- The number at the bottom -----------------------------------------------------------------------------

const PAIR = /(?<![A-Z0-9])([A-Z]{0,4}\d{1,4}[A-Z]?)\s*\/\s*([A-Z]{0,4}\d{1,4})(?![A-Z0-9])/g;
const PROMO = /(?<![A-Z0-9])(SWSH|HGSS|SM|XY|BW|DP)\s?(\d{1,3})(?!\d)/;

/** What OCR often makes of a slash or a zero between digits, put right: "136|189", "136I189", "1O5/189". */
function lenient(upper: string): string {
  return upper
    .replace(/(\d)\s*[|\\IL]\s*(\d)/g, "$1/$2")
    .replace(/(?<=\d)O|O(?=\d)/g, "0");
}

/**
 * The first "number/total" in a line of text: "136/189", "SVI EN 136/198", "TG05/TG30". A total of digits under 15 is
 * a Magic creature's power and toughness ("3/3"), not a set's count, and a number far beyond its total isn't a card's.
 */
export function printedPairIn(text: string): string | null {
  const upper = text.toUpperCase();
  for (const t of [upper, lenient(upper)]) {
    for (const m of t.matchAll(PAIR)) {
      const [, number, total] = m;
      if (/^\d+$/.test(total)) {
        if (Number(total) < 15) continue;
        if (/^\d+$/.test(number) && Number(number) > Number(total) + 400) continue;
      }
      return `${number}/${total}`;
    }
  }
  return null;
}

/** A Pokémon promo's number ("SWSH 050" → "SWSH050"), or null. */
export function promoNumberIn(text: string): string | null {
  const m = lenient(text.toUpperCase()).match(PROMO);
  return m ? `${m[1]}${m[2]}` : null;
}

/** A Magic set code beside its language: "MOM • EN", "LTR * EN" (the dot read as a star, a full stop or a «). */
const SET_WITH_DOT = /(?<![A-Z0-9])([A-Z0-9]{3,5})\s*[•·*.,«»]\s*EN(?![A-Z])/;
const SET_BARE = /(?<![A-Z0-9])([A-Z0-9]{3,5})\s+EN(?![A-Z])/;

function setCodeIn(text: string, bare: boolean): string | null {
  const m = text.toUpperCase().match(bare ? SET_BARE : SET_WITH_DOT);
  return m ? normalizeSetCode(m[1]) : null;
}

/** A Magic collector number in a line: "0123 R", "123/274 R" (its first part), never a year after a ©. */
function magicNumberIn(text: string): string | null {
  const pair = printedPairIn(text);
  if (pair) return pair.split("/")[0];
  const upper = lenient(text.toUpperCase());
  for (const m of upper.matchAll(/(?<![\d/©])(\d{1,4})(?![\d/])/g)) {
    const n = m[1];
    const before = upper.slice(Math.max(0, (m.index ?? 0) - 3), m.index ?? 0);
    if (/©|\(C\)|TM/.test(before)) continue;
    if (n.length === 4 && !n.startsWith("0") && Number(n) >= 1990 && Number(n) <= 2039) continue;
    return n;
  }
  return null;
}

const POKEMON_CUES = /pok[eé]mon|nintendo|creatures|game\s?freak|\bHP\s?\d|\d\s?HP\b|weakness|resistance|retreat|evolves/i;
/** Magic's copyright line. Pokémon cards of 1999-2003 say "Wizards" too, beside Nintendo: Pokémon's cues come first. */
const MAGIC_CUES = /wizards|of the coast/i;

// --- Reading the lines ------------------------------------------------------------------------------------

/**
 * What the OCR's lines say about the card. The name is the top-most line near the card's top among those with the
 * largest letters (hit points, costs, stage labels and "Evolves from" lines are left out); the number is looked for from
 * the bottom up.
 */
export function readCardLines(lines: OcrLine[]): CardReading {
  const kept = lines
    .map((l) => ({ words: l.words.filter((w) => w.confidence >= MIN_CONFIDENCE && w.text.trim() && height(w) > 0) }))
    .filter((l) => l.words.length);
  if (!kept.length) return { ...EMPTY_READING };
  const top = (l: { words: OcrWord[] }) => Math.min(...l.words.map((w) => w.y0));
  const text = (l: { words: OcrWord[] }) => l.words.map((w) => w.text).join(" ");
  const all = kept.flatMap((l) => l.words);
  // Very tall "words" are usually shapes in the artwork read as letters.
  const tallest = median(all.map(height)) * 4;

  // The name: printed along the top of the card (Pokémon and Magic alike). Heights only break ties: OCR's word boxes
  // often take in the artwork or a frame line beside them, so a small word can come out tall.
  const sure = all.filter((w) => w.confidence >= NAME_CONFIDENCE);
  const spanTop = Math.min(...(sure.length ? sure : all).map((w) => w.y0));
  const spanBottom = Math.max(...(sure.length ? sure : all).map((w) => w.y1));
  const zone = spanTop + (spanBottom - spanTop) * TOP_ZONE;
  const candidates = kept
    // An evolution's small print beside the name: "Evolves from Sentret", and on old cards "Put Charizard on the Stage 1 card".
    .filter((l) => !/\bevolves\b|^put\b.*\bon\b/i.test(l.words.map((w) => w.text).join(" ")))
    .map((l) => {
      const names = l.words
        .filter((w) => w.confidence >= NAME_CONFIDENCE && height(w) <= tallest)
        .map((w) => ({ w, t: nameWord(w.text) }))
        .filter((x) => x.t && !isStop(x.t));
      const core = names.filter((x) => isCore(x.t));
      return { line: l, names, core, size: median(core.map((x) => height(x.w))) };
    })
    .filter((c) => c.core.length);
  // Nothing at the top: no name rather than a word from the card's text (a wrong name sends a wrong search).
  const pool = candidates.filter((c) => top(c.line) <= zone);
  let name = "";
  let words: string[] = [];
  if (pool.length) {
    const biggest = Math.max(...pool.map((c) => c.size));
    const big = pool.filter((c) => c.size >= biggest * 0.6).sort((a, b) => top(a.line) - top(b.line));
    const chosen = big[0];
    const ordered = [...chosen.names].sort((a, b) => a.w.x0 - b.w.x0);
    // An ending counts only after the name's first word ("V Pikachu" isn't a name; "Mr. Mime" is).
    const first = ordered.findIndex((x) => !isSuffix(x.t));
    name = ordered
      .slice(first)
      .map((x) => x.t)
      .join(" ")
      .slice(0, 80);
    words = [
      ...new Set(
        pool
          .flatMap((c) => c.core.map((x) => x.t.replace(/[^\p{L}'-]/gu, "")))
          .filter((t) => t.length >= 3),
      ),
    ].slice(0, 12);
  }

  // The number and the set code, from the bottom up.
  const bottomUp = [...kept].sort((a, b) => top(b) - top(a));
  const joined = kept.map(text).join("\n");
  let number = "";
  let setCode = "";
  let source: CardSource | null = null;
  for (const l of bottomUp) {
    const code = setCodeIn(text(l), false);
    if (code) {
      setCode = code;
      source = "scryfall";
      break;
    }
  }
  if (!setCode) {
    for (const l of bottomUp) {
      const pair = printedPairIn(text(l));
      if (pair) {
        number = pair;
        break;
      }
    }
  }
  if (!setCode && !number) {
    for (const l of bottomUp) {
      const code = setCodeIn(text(l), true);
      if (code) {
        setCode = code;
        source = "scryfall";
        break;
      }
    }
  }
  if (setCode) {
    // Magic: the collector number sits on the set code's line or the line above it.
    const at = bottomUp.findIndex((l) => setCodeIn(text(l), false) === setCode || setCodeIn(text(l), true) === setCode);
    for (const l of bottomUp.slice(Math.max(0, at), at + 3)) {
      const n = magicNumberIn(text(l).replace(/(?<![A-Z0-9])[A-Z0-9]{3,5}\s*[•·*.,«»]?\s*EN(?![A-Z]).*$/i, ""));
      if (n) {
        number = n;
        break;
      }
    }
  } else if (!number) {
    for (const l of bottomUp) {
      const promo = promoNumberIn(text(l));
      if (promo) {
        number = promo;
        break;
      }
    }
  }
  if (!source) source = POKEMON_CUES.test(joined) ? "tcgdex" : MAGIC_CUES.test(joined) ? "scryfall" : number.includes("/") ? "tcgdex" : null;
  return { source, name, words, number, setCode };
}

// --- Ordering the matches ---------------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 0 to 1: how alike two names are, their Pokémon endings ("ex", "V") left out. */
export function nameSimilarity(a: string, b: string): number {
  const core = (s: string) =>
    foldName(s)
      .split(" ")
      .filter((w) => w && !SUFFIXES.has(w))
      .join("");
  const x = core(a);
  const y = core(b);
  if (!x || !y) return 0;
  return 1 - editDistance(x, y) / Math.max(x.length, y.length);
}

interface Rankable {
  name: string;
  number: string;
  /** Found by the number and set count, or set code, printed on the card. */
  exact?: boolean;
}

/**
 * The matches in order of fit: how close the name is to what was read (or to another large word on the card, a little
 * less), plus the number when it's the one printed, plus a little when the number and the set's count (or set code)
 * found it. `best` says the first is a confident match: the name and number both fit, or the name alone fits, and it
 * stands clearly ahead of the next.
 */
export function rankCardHits<T extends Rankable>(hits: T[], reading: Pick<CardReading, "name" | "words" | "number">): { hits: T[]; best: boolean } {
  const want = reading.number ? cardNumberKey(reading.number) : null;
  const scored = hits.map((hit, i) => {
    const byName = reading.name ? nameSimilarity(hit.name, reading.name) : 0;
    const byWord = Math.max(
      0,
      ...foldName(hit.name)
        .split(" ")
        .filter((w) => w.length >= 3 && !SUFFIXES.has(w))
        .flatMap((w) => reading.words.map((r) => nameSimilarity(w, r) * 0.9)),
    );
    const name = Math.max(byName, byWord);
    const number = want !== null && cardNumberKey(hit.number) === want;
    return { hit, i, name, score: name + (number ? 0.8 : 0) + (hit.exact ? 0.3 : 0) };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const [first, second] = scored;
  const margin = first && second ? first.score - second.score : Infinity;
  const best = !!first && ((first.score >= 1.4 && margin >= 0.1) || (first.name >= 0.9 && margin >= 0.15));
  return { hits: scored.map((s) => s.hit), best };
}
