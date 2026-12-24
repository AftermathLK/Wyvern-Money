/**
 * Finding what a collection item is (plain: browser + server, no network). A graded slab is found by the cert number
 * on its label: read from the label's barcode on the device (`readCertBarcode`), looked up at PSA with the household's
 * own key (`psaCertDetails` turns PSA's answer into the item's fields), or only linked to the grader's own page
 * (`certPageUrl`, opened by the person; nothing reads it). A raw card is found by the number printed on it, "123/182"
 * (`parsePrintedNumber`): the total picks the set. An AI reading of a card photo (`readAiCardAnswer`) only fills in that
 * search; the person always picks the card.
 */
import { z } from "zod";
import type { CardSource } from "./collectible-prices";
import { COLLECTION_LIMITS, CollectionInputError, type CollectibleKind, type Grader } from "./collections";

/** A cert number as stored: letters and digits in capitals, 4 to 20 of them (spaces and dashes dropped). */
export function normalizeCert(raw: string): string | null {
  const v = raw.trim().replace(/[\s-]+/g, "").toUpperCase();
  if (!v) return null;
  if (!/^[A-Z0-9]{4,20}$/.test(v)) throw new CollectionInputError("A cert number is 4 to 20 letters and digits.");
  return v;
}

/** The grader's own page for a cert, for the person to open. Only graders whose page takes the number in its address. */
export function certPageUrl(grader: Grader, cert: string): string | null {
  const c = encodeURIComponent(cert);
  if (grader === "psa") return `https://www.psacard.com/cert/${c}`;
  if (grader === "cgc") return `https://www.cgccards.com/certlookup/${c}/`;
  if (grader === "pcgs") return `https://www.pcgs.com/cert/${c}`;
  return null;
}

const GRADER_HOSTS: [RegExp, Grader][] = [
  [/(^|\.)psacard\.com$/, "psa"],
  [/(^|\.)cgccards\.com$/, "cgc"],
  [/(^|\.)beckett\.com$/, "bgs"],
  [/(^|\.)gosgc\.com$/, "sgc"],
  [/(^|\.)pcgs\.com$/, "pcgs"],
  [/(^|\.)ngccoin\.com$/, "ngc"],
];

export interface CertRead {
  /** Known only when the barcode is a grader's web address. */
  grader: Grader | null;
  cert: string;
}

/**
 * What one barcode on a slab's label says: a grader's address (a QR code: the grader from its host, the cert = the
 * longest run of 5+ digits in its path or query, the first when two are as long) or the cert number itself: one
 * unbroken run of letters, digits and dashes with at least four digits (labels print digits; words aren't certs).
 */
export function readCertBarcode(text: string): CertRead | null {
  const t = text.trim();
  if (!t || t.length > 300) return null;
  if (/^https?:\/\//i.test(t)) {
    let url: URL;
    try {
      url = new URL(t);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    const grader = GRADER_HOSTS.find(([re]) => re.test(host))?.[1] ?? null;
    let cert = "";
    for (const run of `${url.pathname} ${url.search}`.match(/\d{5,20}/g) ?? []) if (run.length > cert.length) cert = run;
    return cert ? { grader, cert } : null;
  }
  if (!/^[A-Za-z0-9-]{4,24}$/.test(t) || (t.match(/\d/g)?.length ?? 0) < 4) return null;
  const cert = safeCert(t);
  return cert ? { grader: null, cert } : null;
}

/** Of everything read off a label, the reading that names its grader, else the first that is a cert number. */
export function pickCert(texts: string[]): CertRead | null {
  const reads = texts.map(readCertBarcode).filter((r): r is CertRead => r !== null);
  return reads.find((r) => r.grader) ?? reads[0] ?? null;
}

// --- The number printed on a card ------------------------------------------------------------------------

export interface PrintedNumber {
  /** As printed, in capitals: "004", "TG05", "123A". */
  number: string;
  /** The set's count after the slash ("182", "TG30"); null when none was typed. */
  total: string | null;
}

/**
 * "123/182", "004 / 102", "SV4 EN 123/182", "TG05/TG30" → number and total (the first "a/b" in what's typed);
 * "136", "123a", "★12" → the number alone. Null for anything else.
 */
export function parsePrintedNumber(raw: string): PrintedNumber | null {
  const t = raw.trim().toUpperCase();
  if (!t || t.length > 40) return null;
  const pair = t.match(/(?:^|[^A-Z0-9])([A-Z]{0,4}\d{1,4}[A-Z]?)\s*\/\s*([A-Z]{0,4}\d{1,4})(?![A-Z0-9])/);
  if (pair) return { number: pair[1], total: pair[2] };
  return /^[A-Z0-9★†-]{1,12}$/.test(t) && /\d/.test(t) ? { number: t, total: null } : null;
}

/** The set's printed count as a number, when it's digits alone ("182" → 182; "TG30" → null). */
export function officialCount(total: string | null): number | null {
  if (!total || !/^\d{1,4}$/.test(total)) return null;
  const n = Number(total);
  return n > 0 ? n : null;
}

/**
 * The ways a catalog may spell a printed number, most likely first: as typed, without leading zeros, and zero-padded
 * to the width of the set's count ("4" of "102" → "004"). At most three.
 */
export function numberSpellings(p: PrintedNumber): string[] {
  const m = p.number.match(/^([A-Z]*)(\d+)([A-Z]?)$/);
  if (!m) return [p.number];
  const [, pre, digits, post] = m;
  const bare = String(Number(digits));
  const width = p.total?.match(/\d+/)?.[0].length ?? 0;
  const padded = bare.padStart(width, "0");
  return [...new Set([p.number, pre + bare + post, pre + padded + post])].slice(0, 3);
}

/**
 * A card number for comparing two spellings: what's before a slash, lower case, without leading zeros, also after a
 * letter prefix ("4/102", "004" → "4"; "TG05", "tg5" → "tg5").
 */
export const cardNumberKey = (n: string) =>
  n.trim().split("/")[0].trim().toLowerCase().replace(/^([a-z]*)0+(?=\d)/, "$1");

/** A set code as printed on a Magic card ("MOM", "LTR", "2X2"): 2 to 6 letters and digits, else null. */
export function normalizeSetCode(raw: string): string | null {
  const v = raw.trim().toUpperCase();
  return /^[A-Z0-9]{2,6}$/.test(v) && /[A-Z]/.test(v) ? v : null;
}

/** Why a card search has too little to go on, or null when it can run. */
export function cardQueryProblem(q: { source: CardSource; name: string; number: string; setCode: string }): string | null {
  if (q.name.trim().length >= 2) return null;
  const p = parsePrintedNumber(q.number);
  if (q.source === "tcgdex") return p && officialCount(p.total) ? null : "Type the card's name, or its number with the set's count after the slash (123/182).";
  return p && normalizeSetCode(q.setCode) ? null : "Type the card's name, or the set code and number printed at its bottom (MOM and 123).";
}

// --- PSA's answer ----------------------------------------------------------------------------------------

const str = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .nullish();

/** The parts of PSA's cert answer that are used (`PublicCertificationModel` in PSA's public API). */
export const psaAnswerSchema = z.object({
  PSACert: z
    .object({
      CertNumber: str,
      Year: str,
      Brand: str,
      Category: str,
      CardNumber: str,
      Subject: str,
      Variety: str,
      CardGrade: str,
      GradeDescription: str,
    })
    .nullish(),
  IsValidRequest: z.boolean().nullish(),
  ServerMessage: z.string().nullish(),
});
export type PsaAnswer = z.infer<typeof psaAnswerSchema>;

export interface CertDetails {
  grader: Grader;
  cert: string;
  kind: CollectibleKind;
  name: string;
  setName: string;
  number: string;
  grade: string;
}

function safeCert(v: string): string | null {
  try {
    return normalizeCert(v);
  } catch {
    return null;
  }
}

/** Spaces collapsed, control characters dropped, cut to `max`. */
function clean(v: string | null | undefined, max: number): string {
  return (v ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * PSA's cert as the item's fields, written as PSA prints them: name = the subject, set = year, brand and variety,
 * number = the card number, grade = "PSA " + the grade ("PSA GEM MT 10"). Null when PSA sent no cert or no subject.
 */
export function psaCertDetails(answer: PsaAnswer, cert: string): CertDetails | null {
  const c = answer.PSACert;
  if (!c) return null;
  const name = clean(c.Subject, COLLECTION_LIMITS.name);
  if (!name) return null;
  const gradeText = clean(c.CardGrade || c.GradeDescription, COLLECTION_LIMITS.grade - 4);
  const category = (c.Category ?? "").toUpperCase();
  return {
    grader: "psa",
    cert: safeCert(c.CertNumber ?? "") ?? cert,
    kind: /COIN/.test(category) ? "coin" : /PACK|BOX/.test(category) ? "sealed" : /CARD|TCG/.test(category) || !category ? "card" : "other",
    name,
    setName: clean([c.Year, c.Brand, c.Variety].filter(Boolean).join(" "), COLLECTION_LIMITS.setName),
    number: clean(c.CardNumber, COLLECTION_LIMITS.number),
    grade: gradeText ? `PSA ${gradeText}` : "PSA",
  };
}

// --- An AI's reading of a card photo ----------------------------------------------------------------------

export const CARD_GAMES = ["pokemon", "magic"] as const;
export type CardGame = (typeof CARD_GAMES)[number];

export interface AiCardGuess {
  game: CardGame | null;
  name: string;
  setName: string;
  setCode: string;
  number: string;
}

const aiAnswerSchema = z.object({
  game: z.string().nullish(),
  name: z.string().nullish(),
  set: z.string().nullish(),
  setCode: z.string().nullish(),
  number: z.string().nullish(),
});

/**
 * The JSON object an AI model answered about a card photo (the first {...} in its reply), checked and cut down to the
 * search's fields. Null when there's no object or nothing usable in it.
 */
export function readAiCardAnswer(reply: string): AiCardGuess | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = aiAnswerSchema.safeParse(json);
  if (!parsed.success) return null;
  const a = parsed.data;
  const g = (a.game ?? "").toLowerCase();
  const game: CardGame | null = /pok/.test(g) ? "pokemon" : /magic|mtg/.test(g) ? "magic" : null;
  const printed = parsePrintedNumber(clean(a.number, COLLECTION_LIMITS.number));
  const guess: AiCardGuess = {
    game,
    name: clean(a.name, COLLECTION_LIMITS.name),
    setName: clean(a.set, COLLECTION_LIMITS.setName),
    setCode: normalizeSetCode(clean(a.setCode, 10)) ?? "",
    number: printed ? (printed.total ? `${printed.number}/${printed.total}` : printed.number) : "",
  };
  return guess.name || guess.number ? guess : null;
}

/** What the AI is asked (the photo goes with it; nothing else about the person or the collection). */
export const CARD_PHOTO_PROMPT =
  "The photo shows one trading card. Read what is printed on it and reply with one JSON object only, no other text: " +
  '{"game": "pokemon" or "magic" or "other", "name": the card\'s name, "set": the set\'s name if you know it, ' +
  '"setCode": the set code printed near the bottom (Magic, newer Pokémon), "number": the collector number as printed, ' +
  'like "123/182" or "0123"}. Use an empty string for anything you can\'t read.';
