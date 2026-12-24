/**
 * Reading a receipt's text (from the browser's OCR of a photo, or a PDF's own text): its total, date and who it's
 * from, as suggestions a person checks before saving (plain module, browser + tests). Nothing here is sent anywhere.
 *
 * The total is the amount on the line that says what it is ("Grand total", "Amount paid", "Total"), never a subtotal,
 * tax or savings line; without one, the largest amount is offered and marked as a guess. OCR misreads a few letters
 * (T0TAL, TOTAI, S12.34), which the patterns allow for.
 */
import { addDays, isISODate, type ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";

export interface ReceiptReading {
  totalCents: Cents | null;
  /** True when a line named the total; false when it's the largest amount on the receipt (a guess). */
  totalLabeled: boolean;
  date: ISODate | null;
  vendor: string | null;
  /** A cost label for a known shipper, grader or marketplace: "Grading (PSA)". */
  label: string | null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Known issuers: the one named first in the text wins (an invoice names itself at the top). */
const VENDORS: { re: RegExp; vendor: string; label: string }[] = [
  { re: /\bPSA\b|professional\s+sports\s+authenticator|psacard/i, vendor: "PSA", label: "Grading (PSA)" },
  { re: /\bBGS\b|beckett/i, vendor: "Beckett", label: "Grading (Beckett)" },
  { re: /\bCGC\b|certified\s+guaranty/i, vendor: "CGC", label: "Grading (CGC)" },
  { re: /\bSGC\b|sportscard\s+guaranty/i, vendor: "SGC", label: "Grading (SGC)" },
  { re: /\bPCGS\b|professional\s+coin\s+grading/i, vendor: "PCGS", label: "Grading (PCGS)" },
  { re: /\bNGC\b|numismatic\s+guaranty/i, vendor: "NGC", label: "Grading (NGC)" },
  { re: /\bUSPS\b|united\s+states\s+postal|postal\s+service|post\s+office/i, vendor: "USPS", label: "Shipping (USPS)" },
  { re: /\bfed\s?ex\b/i, vendor: "FedEx", label: "Shipping (FedEx)" },
  { re: /\bUPS\b|the\s+ups\s+store/i, vendor: "UPS", label: "Shipping (UPS)" },
  { re: /\bpirate\s?ship\b/i, vendor: "Pirate Ship", label: "Shipping (Pirate Ship)" },
  { re: /\bebay\b/i, vendor: "eBay", label: "Fees (eBay)" },
  { re: /\btcg\s?player\b/i, vendor: "TCGplayer", label: "Fees (TCGplayer)" },
  { re: /\bpaypal\b/i, vendor: "PayPal", label: "Fees (PayPal)" },
];

// Total lines, strongest first. A subtotal or a total of items, savings or tax never counts.
const TOTAL_WORD = "t[o0]ta[l1i|]";
const RANKS: RegExp[] = [
  new RegExp(`\\bgrand\\s*${TOTAL_WORD}\\b`, "i"),
  new RegExp(`\\b(${TOTAL_WORD}\\s+(paid|charged|due|amount)|amount\\s+(paid|charged|due)|order\\s+${TOTAL_WORD}|balance\\s+due|invoice\\s+${TOTAL_WORD})\\b`, "i"),
  new RegExp(`\\b${TOTAL_WORD}\\b`, "i"),
  /\b(visa|mastercard|master\s*card|amex|american\s+express|discover|debit|credit\s+card|card\s+remit|charged\s+to|payment)\b/i,
];
const NOT_TOTAL = new RegExp(`sub\\s*-?\\s*${TOTAL_WORD}|${TOTAL_WORD}\\s+(savings|saved|discount|items?|qty|quantity|weight|tax|points)|(savings|items?|qty)\\s+${TOTAL_WORD}|you\\s+saved`, "i");

/** Dates in a line: ISO, M/D/Y (2- or 4-digit year), "Dec 12, 2026", "12 Dec 2026". */
function datesIn(line: string): { day: ISODate; at: number; end: number }[] {
  const out: { day: ISODate; at: number; end: number }[] = [];
  const push = (y: number, m: number, d: number, at: number, end: number) => {
    const day = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (isISODate(day)) out.push({ day, at, end });
  };
  for (const m of line.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) push(+m[1], +m[2], +m[3], m.index, m.index + m[0].length);
  for (const m of line.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g)) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    push(y, +m[1], +m[2], m.index, m.index + m[0].length);
  }
  for (const m of line.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mo >= 0) push(+m[3], mo + 1, +m[2], m.index, m.index + m[0].length);
  }
  for (const m of line.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mo >= 0) push(+m[3], mo + 1, +m[1], m.index, m.index + m[0].length);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Amounts in a line (dates and times taken out first): "$1,234.56", "12.34", OCR's "S12.34" and "12 .34". */
function amountsIn(line: string): Cents[] {
  let s = line;
  for (const d of datesIn(line).reverse()) s = s.slice(0, d.at) + " ".repeat(d.end - d.at) + s.slice(d.end);
  s = s.replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ");
  const out: Cents[] = [];
  for (const m of s.matchAll(/(?:^|[^\w.])-?(?:\$|S(?=\d)|USD\s?)?\s?(\d{1,3}(?:,\d{3})+|\d{1,7})\s?\.\s?(\d{2})(?![\d.])/g)) {
    out.push(Number(m[1].replace(/,/g, "")) * 100 + Number(m[2]));
  }
  return out;
}

export function readReceiptText(text: string, today: ISODate): ReceiptReading {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  // The total: the strongest labeled line (its last amount; the next line's when the label stands alone).
  let best: { rank: number; cents: Cents } | null = null;
  lines.forEach((line, i) => {
    if (NOT_TOTAL.test(line)) return;
    const rank = RANKS.findIndex((re) => re.test(line));
    if (rank < 0) return;
    let amounts = amountsIn(line);
    if (!amounts.length && i + 1 < lines.length && !RANKS.some((re) => re.test(lines[i + 1]))) amounts = amountsIn(lines[i + 1]);
    const cents = amounts[amounts.length - 1];
    if (!cents) return;
    if (!best || rank < best.rank || (rank === best.rank && rank < 3)) best = { rank, cents };
  });
  const found = best as { rank: number; cents: Cents } | null;
  const all = lines.flatMap(amountsIn).filter((c) => c > 0);
  const totalCents = found ? found.cents : all.length ? Math.max(...all) : null;

  // The first date that could be the receipt's: not in the future, within ten years.
  const earliest = addDays(today, -3660);
  let date: ISODate | null = null;
  for (const line of lines) {
    const d = datesIn(line).find((x) => x.day <= today && x.day >= earliest);
    if (d) {
      date = d.day;
      break;
    }
  }

  // Who it's from: a known issuer named first, else the first line that reads like a name.
  let known: (typeof VENDORS)[number] | null = null;
  let knownAt = Infinity;
  for (const v of VENDORS) {
    const m = v.re.exec(text);
    if (m && m.index < knownAt) {
      known = v;
      knownAt = m.index;
    }
  }
  const nameLine = lines.find((l) => /[A-Za-z]{3}/.test(l) && l.length <= 40 && !amountsIn(l).length && !datesIn(l).length);
  return {
    totalCents,
    totalLabeled: !!found,
    date,
    vendor: known?.vendor ?? nameLine ?? null,
    label: known?.label ?? null,
  };
}
