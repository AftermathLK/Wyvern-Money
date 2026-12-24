/**
 * Email bodies as plain lines, and labelled fields read from them (plain module, pure). Bank alerts
 * put their figures in HTML tables; a table row becomes one line with its cells joined by " | ", so
 * "Payment Amount:" and its value end up side by side however the bank lays the table out. Fields
 * are found by their label, never by position, so a template tweak (a new row, another wrapper)
 * doesn't move them.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  reg: "®",
  trade: "™",
  copy: "©",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  middot: "·",
  bull: "•",
  dollar: "$",
  colon: ":",
  zwnj: "",
  zwj: "",
  shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? m;
  });
}

/** No figure of an alert stands further along its line. */
const MAX_LINE = 5000;

/** Line endings, invisible characters and runs of spaces, line by line; blank lines dropped. */
export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[   ]/g, " ")
    .replace(/[­͏​-‍⁠﻿]/g, "")
    .split("\n")
    .map((line) =>
      line
        .replace(/\s+/g, " ")
        .replace(/(?: ?\| ?)+/g, " | ")
        .replace(/^ ?\| ?| ?\| ?$/g, "")
        .trim()
        .slice(0, MAX_LINE),
    )
    .filter(Boolean)
    .join("\n");
}

/** Elements left out with all that is in them. */
const UNREAD = new Set(["head", "style", "script", "title", "noscript"]);
const ENDS_LINE = new Set(["/p", "/div", "/tr", "/li", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6", "/table", "/tbody", "/thead", "/section", "/article", "/center", "/blockquote", "br"]);

/**
 * HTML to lines: rows, paragraphs and breaks end a line; table cells are joined by " | ". One pass from start to end: an email of
 * nothing but "<" takes no longer than another.
 */
export function htmlToText(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  /** Where each of these is next; one that isn't there any more isn't looked for again. */
  const ahead = new Map<string, number>();
  const find = (what: string, from: number) => {
    let at = ahead.get(what);
    if (at === undefined || at < from) {
      const next = lower.indexOf(what, from);
      at = next < 0 ? Infinity : next;
      ahead.set(what, at);
    }
    return at;
  };
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = Math.min(find("<", at), html.length);
    out += html.slice(at, open);
    if (open === html.length) break;
    if (lower.startsWith("<!--", open) && find("-->", open + 4) !== Infinity) {
      at = find("-->", open + 4) + 3;
      continue;
    }
    const close = find(">", open);
    const name = /^\/?[a-z][a-z0-9]*|^[!?]/.exec(lower.slice(open + 1, open + 20))?.[0];
    if (!name || close === Infinity) {
      // "Less than", or a tag that never ends.
      out += "<";
      at = open + 1;
      continue;
    }
    at = close + 1;
    if (UNREAD.has(name) && find(`</${name}`, at) !== Infinity) at = Math.min(find(">", find(`</${name}`, at)) + 1, html.length);
    else out += ENDS_LINE.has(name) ? "\n" : name === "/td" || name === "/th" ? " | " : " ";
  }
  return normalizeText(decodeEntities(out));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The value after the first of `labels` found ("Payment Amount: | $12.34" → "$12.34"), else the next
 * line when the label stands alone on its line. Labels match whatever the capitals; a colon after
 * them is optional.
 */
export function labelValue(text: string, labels: readonly string[]): string | null {
  const lines = text.split("\n");
  for (const label of labels) {
    const re = new RegExp(`(?:^|[\\s|(])${escapeRe(label.replace(/:$/, ""))}\\s*:?\\s*(?:\\|\\s*)*(.*)$`, "i");
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const value = m[1].split(" | ")[0].trim();
      if (value) return value;
      const next = lines[i + 1]?.split(" | ")[0].trim();
      if (next) return next;
    }
  }
  return null;
}

/** The first money figure in a value ("$1,234.56", "-$5.00", "$12.00 CR", "(12.00)"), as text. */
export function moneyToken(value: string | null): string | null {
  if (!value) return null;
  const m = /\(?-?\s*\$?\s*-?\d[\d,]*\.\d{2}\)?(?:\s*(?:CR|DR)\b)?/i.exec(value);
  return m ? m[0].replace(/\s+/g, "") : null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

function isoOf(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** A calendar date in a value: 03/14/2026, 3/14/26, 2026-03-14, March 14, 2026, Mar 14 2026. */
export function dateToken(value: string | null): string | null {
  if (!value) return null;
  let m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(value);
  if (m) return isoOf(Number(m[3]), Number(m[1]), Number(m[2]));
  m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value);
  if (m) return isoOf(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i.exec(value);
  if (m) return isoOf(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]));
  return null;
}

/** Last four digits after "ending in" anywhere in the text. */
export function lastFour(text: string): string | null {
  const m = /ending\s+in\s*:?\s*(?:\|\s*)*(?:[x*•·.\s]*)(\d{4})\b/i.exec(text);
  return m ? m[1] : null;
}

/** A card or product name as a subject names it, without trademark signs and spare spaces. */
export function cleanName(s: string | null | undefined, max = 80): string | null {
  const v = (s ?? "")
    .replace(/[®™©℠]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return v ? v.slice(0, max) : null;
}
