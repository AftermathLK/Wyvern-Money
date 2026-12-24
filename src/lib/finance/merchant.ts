/**
 * Tier 2 helper: normalize noisy bank descriptions into a stable merchant key + clean display name.
 *   "SQ *BLUE BOTTLE COFFEE 4421 OAKLAND CA"  -> key "blue bottle coffee", name "Blue Bottle Coffee"
 *   "AMAZON.COM*2K4LP0QX3 AMZN.COM/BILL WA"   -> key "amazon",             name "Amazon"
 *   "POS DEBIT 0412 TRADER JOE'S #552 BERKELEY CA" -> "trader joes"
 */

const US_STATES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";

// "\b" knows no accented letters: "POSÉIDON" doesn't start with "POS".
const PREFIXES: RegExp[] = [
  /^(POS|DBT|DEBIT|CREDIT|ACH|ATM|CHECKCARD|CHECK CARD|VISA|MC|PURCHASE|RECURRING|PREAUTHORIZED|ELECTRONIC|ONLINE|WEB|MOBILE)\b(?!\p{L})[\s:-]*/u,
  /^(DEBIT CARD PURCHASE|CARD PURCHASE|POS PURCHASE|POS DEBIT|POS WITHDRAWAL|VISA DDA PUR|DDA PURCHASE|PURCHASE AUTHORIZED ON \d{1,2}\/\d{1,2})\b(?!\p{L})[\s:-]*/u,
  /^(SQ|SQU|TST|PP|PAYPAL|IC|DD|BT|SP|GOOGLE|APL|APPLE PAY|IN|PY|WPY|EB|EVENTBRITE)\s*\*\s*/,
];

const NOISE: RegExp[] = [
  /\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, // dates
  /\b\d{3}[-.]\d{3}[-.]\d{4}\b/g, // phone numbers
  /\b(X{2,}|\*{2,})\d{2,4}\b/g, // card suffixes XXXX1234
  /\bCARD\s*\d{2,4}\b/g,
  /#\s*\d+/g, // store numbers
  /\b(STORE|STR|NO|REF|TRACE|ID|SEQ)\s*[:#]?\s*\d+\b/g,
  /\*[A-Z0-9]{5,}\b/g, // processor reference codes
  /\b[A-Z]*\d[A-Z0-9]{5,}\b/g, // alphanumeric refs with digits
  /\b\d{3,}\b/g, // long numbers
  new RegExp(`\\s+(${US_STATES})(\\s+\\d{5}(-\\d{4})?)?\\s*$`), // trailing state (+zip)
  /\.(COM|NET|ORG)\b(\/\S*)?/g,
  /\bAMZN\b.*$/,
];

/** "... OAKLAND CA" / "... SAN FRANCISCO CA 94103": a descriptor that ends in a US state (+zip). */
const STATE_TAIL = new RegExp(`\\s(${US_STATES})(\\s+\\d{5}(-\\d{4})?)?\\s*$`);
/** First words of common multi-word US city names ("SAN JOSE", "NEW YORK", "FORT WORTH"). */
const CITY_PREFIXES = new Set([
  "SAN", "SANTA", "LOS", "LAS", "NEW", "SOUTH", "NORTH", "EAST", "WEST", "FORT", "FT", "ST", "SAINT", "EL",
  "LA", "PALO", "MOUNTAIN", "SALT", "BATON", "PALM", "CORPUS", "COLORADO", "CEDAR", "GRAND", "OKLAHOMA",
  "KANSAS", "JERSEY", "VIRGINIA", "WALNUT", "REDWOOD", "DALY", "MENLO", "HALF", "CHULA", "LONG", "BEVERLY",
]);

/**
 * Remove a trailing city, but only when the descriptor carried a state code (a card-network
 * "MERCHANT CITY ST" descriptor). Strips one word, or two when the first is a multi-word city
 * prefix, and always leaves at least one merchant word.
 */
function stripCityTail(s: string): string {
  const words = s.split(" ");
  if (words.length < 2) return s;
  const take = words.length >= 3 && CITY_PREFIXES.has(words[words.length - 2]) ? 2 : 1;
  return words.slice(0, words.length - take).join(" ");
}

const ACRONYMS = new Set(["ATM", "ACH", "USA", "CVS", "BP", "KFC", "IKEA", "HBO", "AT&T", "USPS", "UPS", "DMV", "IRS", "HOA", "PG&E", "ATT"]);

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const up = w.toUpperCase();
      if (ACRONYMS.has(up)) return up;
      const [first] = w;
      return first.toUpperCase() + w.slice(first.length);
    })
    .join(" ");
}

/** Letters without their accents, for keys: one bank prints "CAFÉ", another "CAFE". */
const plainLetters = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");

/** What a key and a shown name keep, and how the bank's words are read in capitals (`toUpperCase` alone makes SS of ß). */
interface Kept {
  capitals: (s: string) => string;
  key: (s: string) => string;
  display: (s: string) => string;
}
const EVERY_LETTER: Kept = {
  capitals: (s) => s.replace(/ß/g, "ẞ").toUpperCase(),
  key: (s) => plainLetters(s.replace(/[ßẞ]/g, "ss")).replace(/[^\p{L}\p{M}\p{N}& ]/gu, ""),
  display: (s) => s.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}&'. -]/gu, ""),
};
/** Versions before 2027 kept A-Z alone; `merchant-backfill.ts` finds what they stored by it. */
const A_TO_Z: Kept = { capitals: (s) => s.toUpperCase(), key: (s) => s.replace(/[^a-z0-9& ]/g, ""), display: (s) => s.replace(/[^A-Za-z0-9&'. -]/g, "") };

export const normalizeMerchant = (raw: string, merchantName?: string | null) => normalizedWith(EVERY_LETTER, raw, merchantName);
export const withoutAccentedLetters = (raw: string, merchantName?: string | null) => normalizedWith(A_TO_Z, raw, merchantName);

function normalizedWith(kept: Kept, raw: string, merchantName?: string | null): { key: string; display: string } {
  const source = (merchantName && merchantName.trim()) || raw || "";
  let s = kept.capitals(source).replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) for (const p of PREFIXES) s = s.replace(p, "");
  const hadMerchantName = !!(merchantName && merchantName.trim());
  if (!hadMerchantName) {
    const hadState = STATE_TAIL.test(s);
    for (const n of NOISE) s = s.replace(n, " ");
    s = s.replace(/\s+/g, " ").trim();
    if (hadState) {
      const withoutCity = stripCityTail(s);
      if (withoutCity.replace(/[^\p{L}\p{N}]/gu, "").length >= 2) s = withoutCity;
    }
  }
  s = s.replace(/[*_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) s = source.toUpperCase().slice(0, 40);
  const words = kept
    .key(s.toLowerCase())
    .split(" ")
    .filter(Boolean);
  const key = words.slice(0, 4).join(" ") || "unknown";
  const display = hadMerchantName ? merchantName!.trim() : titleCase(kept.display(s).trim()) || source;
  // One check from another: the number is all a bank prints of it.
  const check = hadMerchantName ? null : /^(?:CHECK|CHK|CHEQUE)\s*(?:PAID|NUMBER|NO\.?)?\s*#?\s*0*(\d{2,10})$/i.exec(source.trim());
  return { key, display: check ? `Check ${check[1]}` : display.slice(0, 80) };
}

/** Words for how money moved, not who it went to. */
const GENERIC_CORE = new Set([
  "check", "checks", "chk", "cheque", "cheques", "deposit", "deposits", "withdrawal", "withdrawals", "withdraw", "purchase",
  "purchases", "debit", "credit",
]);
/** Words that say no more beside one of those ("check paid", "mobile deposit"). Not "cash" or "atm": those say what it was. */
const GENERIC_FILLER = new Set([
  "paid", "cashed", "number", "no", "image", "electronic", "online", "mobile", "remote", "web", "pos", "ach", "teller", "counter",
  "customer", "branch", "card", "by", "in", "at", "of",
]);

/**
 * A key that names no merchant: every paper check is "check", every plain deposit "deposit", and a name without letters
 * "unknown". Such rows have nothing in common, so merchant memory neither learns from them nor applies to them.
 */
export function isGenericMerchantKey(key: string): boolean {
  if (key === "unknown") return true;
  // A credit union's name for a check.
  const words = key.replace(/^share drafts?\b/, "check").split(" ").filter(Boolean);
  return words.some((w) => GENERIC_CORE.has(w)) && words.every((w) => GENERIC_CORE.has(w) || GENERIC_FILLER.has(w) || /^\d+$/.test(w));
}
