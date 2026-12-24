import { z } from "zod";
import { addDays, isISODate, type ISODate } from "@/lib/dates";
import type { ImportMapping } from "@/lib/db/schema/types";
import { parseCsvAmountToCents } from "@/lib/money";

/**
 * CSV import helpers shared by the browser wizard (parsing, mapping, normalizing) and the server
 * actions (which re-validate the normalized rows — the raw file never leaves the browser).
 */

export const MAX_IMPORT_ROWS = 20_000;

/**
 * Days after the household's today a file's row may still be dated: a bank a few time zones east is
 * already on tomorrow late in the evening. Anything later hasn't happened yet (a scheduled payment),
 * so it isn't imported, as a hand entry can't be dated in the future either.
 */
export const FUTURE_GRACE_DAYS = 1;

/** Why rows dated in the future can't be imported, or null when none are. */
export function futureDatedProblem(dates: readonly string[], today: ISODate): string | null {
  const limit = addDays(today, FUTURE_GRACE_DAYS);
  const late = dates.filter((d) => d > limit).sort();
  if (!late.length) return null;
  const rows = late.length === 1 ? "1 row is" : `${late.length} rows are`;
  return `${rows} dated after today (the first on ${late[0]}). Leave them out of the file, or import it once they have happened.`;
}
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const DELIMITERS = [",", ";", "\t", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** Why a file isn't one of rows and columns in text, or null: a workbook (a zip or Excel's older format), or something else entirely. */
export function notCsv(bytes: Uint8Array): string | null {
  const starts = (...b: number[]) => b.every((v, i) => bytes[i] === v);
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0xd0, 0xcf, 0x11, 0xe0)) return "looks like an Excel workbook. Save it as CSV first (in Excel: Save as → CSV).";
  if (!starts(0xff, 0xfe) && !starts(0xfe, 0xff) && bytes.subarray(0, 4096).includes(0)) return "isn't a CSV file or a PDF.";
  return null;
}

/**
 * A file's text: UTF-8, UTF-16 when it says so (Excel's "Unicode text"), else Windows-1252, which banks and Excel still write.
 * Read as UTF-8, those files turn "Café" into "Caf\uFFFD": another payee, and another id for a row imported before.
 */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * RFC 4180 parser: quoted fields, doubled quotes, CRLF/LF, BOM. Blank lines are dropped. A quote that opens a field and
 * never closes it (or only at some quote further down) is an ordinary character: it would swallow the rows after it.
 */
export function parseCsv(text: string, delimiter?: Delimiter): { rows: string[][]; delimiter: Delimiter } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delim = delimiter ?? detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let opened = 0;
  const endsField = (at: number) => {
    let j = at;
    while (src[j] === " ") j++;
    return src[j] === undefined || src[j] === delim || src[j] === "\n" || src[j] === "\r";
  };
  for (let i = 0; i <= src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === undefined || (c === '"' && /[\r\n]/.test(field) && !endsField(i + 1))) {
        // Not this field's closing quote: read again from the opening one, taken as it stands.
        quoted = false;
        field = '"';
        i = opened;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === undefined) break;
    if (c === '"' && field === "") {
      quoted = true;
      opened = i;
    } else if (c === delim) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return { rows, delimiter: delim };
}

function detectDelimiter(text: string): Delimiter {
  const sample = text.split(/\r?\n/).slice(0, 10);
  let best: Delimiter = ",";
  let bestScore = 0;
  for (const d of DELIMITERS) {
    const counts = sample.map((l) => l.split(d).length - 1).filter((n) => n > 0);
    // Consistent, non-zero column counts across lines win.
    const score = counts.length ? counts.length * 100 + Math.min(...counts) : 0;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** Column reference stored in profiles: the header text, or `#<n>` (1-based) for files without headers. */
export function columnRef(headers: string[] | null, index: number): string {
  return headers ? headers[index] : `#${index + 1}`;
}

export function resolveColumn(ref: string | undefined, headers: string[] | null): number {
  if (!ref) return -1;
  const m = /^#(\d+)$/.exec(ref);
  if (m && (!headers || !headers.includes(ref))) return Number(m[1]) - 1;
  if (!headers) return -1;
  const exact = headers.indexOf(ref);
  if (exact >= 0) return exact;
  const lower = ref.trim().toLowerCase();
  return headers.findIndex((h) => h.trim().toLowerCase() === lower);
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

export const DATE_FORMATS = ["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY", "YYYYMMDD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const DATE_FORMAT_LABEL: Record<DateFormat, string> = {
  "YYYY-MM-DD": "Year-month-day (2026-03-14)",
  "MM/DD/YYYY": "Month/day/year (03/14/2026)",
  "DD/MM/YYYY": "Day/month/year (14/03/2026)",
  YYYYMMDD: "Compact (20260314)",
};

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dt = new Date(`${s}T00:00:00Z`);
  return dt.getUTCDate() === d && dt.getUTCMonth() === m - 1 ? s : null;
}

/** Parse a bank date in the given format. Separators may be / - . or space; time parts are ignored. */
export function parseDate(value: string, format: DateFormat): string | null {
  const v = value.trim().replace(/[T ]\d{1,2}:\d{2}.*$/, "");
  if (!v) return null;
  if (format === "YYYYMMDD") {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    return m ? iso(+m[1], +m[2], +m[3]) : null;
  }
  const parts = v.split(/[/\-. ]+/).filter(Boolean);
  if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const [a, b, c] = parts.map(Number);
  if (format === "YYYY-MM-DD") return parts[0].length === 4 ? iso(a, b, c) : null;
  if (format === "MM/DD/YYYY") return parts[2].length >= 2 ? iso(c, a, b) : null;
  return parts[2].length >= 2 ? iso(c, b, a) : null;
}

/** Whether a file's amounts are written "1.234,56": some can only be read that way, none only the other way ("Total" is neither). */
export function writesDecimalComma(samples: string[]): boolean {
  const reads = (s: string, decimalComma: boolean) => parseCsvAmountToCents(s, { decimalComma }) !== null;
  return samples.some((s) => reads(s, true) && !reads(s, false)) && !samples.some((s) => reads(s, false) && !reads(s, true));
}

/**
 * Formats that read the sample, best first. Bank exports often end with a "Total" or disclaimer
 * line, so a format qualifies when it reads at least 80% of the values; those rows then show up as
 * problems instead of making every format look wrong. Ties keep DATE_FORMATS order, but dates with dots
 * ("01.02.2026") are written day first.
 */
export function detectDateFormats(samples: string[]): DateFormat[] {
  const vals = samples.map((s) => s.trim()).filter(Boolean).slice(0, 5000);
  if (!vals.length) return [];
  const dotted = Number(vals.filter((v) => /^\d{1,2}\.\d{1,2}\./.test(v)).length > vals.length / 2);
  return DATE_FORMATS.map((f) => ({ f, hits: vals.filter((v) => parseDate(v, f) !== null).length }))
    .filter((x) => x.hits > 0 && x.hits >= vals.length * 0.8)
    .sort((a, b) => b.hits - a.hits || dotted * (Number(b.f === "DD/MM/YYYY") - Number(a.f === "DD/MM/YYYY")))
    .map((x) => x.f);
}

/** "12.34", "$12.34", "$-25.00", "-$25.00", "(1,200.00)", "25.00-", "12.00 CR", "12,50 €". */
const AMOUNT_RE = /^[-+(]?\s*[$€£]?\s*[-+(]?\s*(?:\d[\d.,']*|\.\d+)\s*[$€£]?\)?\s*-?\s*(?:CR|DR)?$/i;

/**
 * Whether a file's first row is already a transaction (some banks export no column names). A date or
 * an amount is never a column name; taking one for a header would drop that row from the import.
 */
export function startsWithData(first: string[]): boolean {
  return first.some((c) => {
    const v = c.trim();
    return AMOUNT_RE.test(v) || DATE_FORMATS.some((f) => parseDate(v, f) !== null);
  });
}

// ---------------------------------------------------------------------------------------------
// Mapping -> normalized rows
// ---------------------------------------------------------------------------------------------

export interface TxMappingOptions {
  hasHeader: boolean;
  dateFormat: DateFormat;
  amountMode: "single" | "debit_credit";
  /** Single-amount files where positive numbers are money out (most credit-card exports). */
  invertAmounts: boolean;
  decimalComma: boolean;
}

export interface ParsedTxRow {
  /** 1-based line in the file (for error messages). */
  line: number;
  date: string;
  description: string;
  amountCents: number;
  category: string | null;
  account: string | null;
  notes: string | null;
}

export interface RowProblem {
  line: number;
  message: string;
  /** The row was read fine but is for $0.00 (a card's "interest charge" line): nothing to import. */
  zero?: boolean;
}

/** Rows that couldn't be read, apart from the $0.00 ones, which were. */
export function splitProblems(problems: RowProblem[]): { unreadable: RowProblem[]; zeros: number } {
  const unreadable = problems.filter((p) => !p.zero);
  return { unreadable, zeros: problems.length - unreadable.length };
}

const PAYMENT_RE = /\b(auto ?pay|payment)\b/i;
const NOT_A_PAYMENT_RE = /\b(fee|fees|late|returned|reversal|reversed|protection)\b/i;

/**
 * Whether a credit card's (or loan's) amounts have the wrong sign: its payments come out as money
 * spent or, with no payment among the rows, every row comes out as money in.
 */
export function cardSignsLookReversed(rows: Pick<ParsedTxRow, "description" | "amountCents">[]): boolean {
  if (!rows.length) return false;
  const payments = rows.filter((r) => PAYMENT_RE.test(r.description) && !NOT_A_PAYMENT_RE.test(r.description));
  return payments.length ? payments.every((r) => r.amountCents < 0) : rows.every((r) => r.amountCents > 0);
}

/** Apply a mapping to parsed CSV rows. Rows that can't be read are reported, not guessed. */
export function mapTransactions(
  rows: string[][],
  mapping: ImportMapping,
  opts: TxMappingOptions,
): { rows: ParsedTxRow[]; problems: RowProblem[] } {
  const headers = opts.hasHeader ? (rows[0] ?? []).map((h) => h.trim()) : null;
  const body = opts.hasHeader ? rows.slice(1) : rows;
  const col = (ref?: string) => resolveColumn(ref, headers);
  const iDate = col(mapping.date);
  const iDesc = col(mapping.description);
  const iAmount = col(mapping.amount);
  const iDebit = col(mapping.debit);
  const iCredit = col(mapping.credit);
  const iCat = col(mapping.category);
  const iAcc = col(mapping.account);
  const iNotes = col(mapping.notes);
  const out: ParsedTxRow[] = [];
  const problems: RowProblem[] = [];
  const lineOffset = opts.hasHeader ? 2 : 1;
  body.forEach((r, n) => {
    const line = n + lineOffset;
    const cell = (i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
    const date = parseDate(cell(iDate), opts.dateFormat);
    if (!date) return void problems.push({ line, message: `Can't read the date “${cell(iDate)}”.` });
    const description = cell(iDesc).replace(/\s+/g, " ").slice(0, 500);
    if (!description) return void problems.push({ line, message: "The description is empty." });
    let amountCents: number | null;
    if (opts.amountMode === "single") {
      amountCents = parseCsvAmountToCents(cell(iAmount), { decimalComma: opts.decimalComma });
      if (amountCents !== null && opts.invertAmounts) amountCents = -amountCents;
    } else {
      const debit = cell(iDebit) ? parseCsvAmountToCents(cell(iDebit), { decimalComma: opts.decimalComma }) : 0;
      const credit = cell(iCredit) ? parseCsvAmountToCents(cell(iCredit), { decimalComma: opts.decimalComma }) : 0;
      amountCents = debit === null || credit === null ? null : Math.abs(credit) - Math.abs(debit);
    }
    if (amountCents === null) return void problems.push({ line, message: "Can't read the amount." });
    if (amountCents === 0) return void problems.push({ line, message: "The amount is zero.", zero: true });
    out.push({
      line,
      date,
      description,
      amountCents,
      category: cell(iCat) || null,
      account: cell(iAcc) || null,
      notes: cell(iNotes).slice(0, 1000) || null,
    });
  });
  return { rows: out, problems };
}

export interface ParsedBalanceRow {
  line: number;
  date: string;
  balanceCents: number;
}

/** Which of a day's rows holds its end-of-day balance: the top one in a file that lists the newest first. */
export type DayRow = "top" | "bottom";

export interface MappedBalances {
  /** One row per day, oldest first. */
  rows: ParsedBalanceRow[];
  problems: RowProblem[];
  /** Days listed with more than one different balance. */
  severalDays: number;
  /** The row the file's own order says counts; null when its dates don't show an order. */
  fileDayRow: DayRow | null;
}

/** Oldest or newest first, by which way most dates move from row to row; null when neither (one day only, or no order). */
function dayRowOf(dates: string[]): DayRow | null {
  let later = 0;
  let earlier = 0;
  for (let i = 1; i < dates.length; i++) {
    if (dates[i] > dates[i - 1]) later++;
    else if (dates[i] < dates[i - 1]) earlier++;
  }
  return later === earlier ? null : later > earlier ? "bottom" : "top";
}

/** Daily balances of a file, one per day. `dayRow` is the person's choice for days with several rows, else the file's order. */
export function mapBalances(
  rows: string[][],
  mapping: { date: string; balance: string },
  opts: { hasHeader: boolean; dateFormat: DateFormat; decimalComma: boolean; negate: boolean; dayRow?: DayRow | null },
): MappedBalances {
  const headers = opts.hasHeader ? (rows[0] ?? []).map((h) => h.trim()) : null;
  const body = opts.hasHeader ? rows.slice(1) : rows;
  const iDate = resolveColumn(mapping.date, headers);
  const iBal = resolveColumn(mapping.balance, headers);
  const read: ParsedBalanceRow[] = [];
  const problems: RowProblem[] = [];
  body.forEach((r, n) => {
    const line = n + (opts.hasHeader ? 2 : 1);
    const date = parseDate((r[iDate] ?? "").trim(), opts.dateFormat);
    if (!date) return void problems.push({ line, message: `Can't read the date “${(r[iDate] ?? "").trim()}”.` });
    let cents = parseCsvAmountToCents(r[iBal] ?? "", { decimalComma: opts.decimalComma });
    if (cents === null) return void problems.push({ line, message: "Can't read the balance." });
    if (opts.negate) cents = -cents;
    read.push({ line, date, balanceCents: cents });
  });
  // Several rows for one day (e.g. an export with every transaction): the day's last balance counts.
  const fileDayRow = dayRowOf(read.map((r) => r.date));
  const top = (opts.dayRow ?? fileDayRow) === "top";
  const byDate = new Map<string, ParsedBalanceRow>();
  const several = new Set<string>();
  for (const r of read) {
    const other = byDate.get(r.date);
    if (other && other.balanceCents !== r.balanceCents) several.add(r.date);
    if (!other || !top) byDate.set(r.date, r);
  }
  return { rows: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)), problems, severalDays: several.size, fileDayRow };
}

// ---------------------------------------------------------------------------------------------
// What the browser sends (re-validated on the server)
// ---------------------------------------------------------------------------------------------

const isoDate = z.string().refine(isISODate, "Invalid date");
const cents = z.number().int().refine(Number.isSafeInteger);

export const importTxRowSchema = z.object({
  accountId: z.uuid(),
  date: isoDate,
  description: z.string().trim().min(1).max(500),
  amountCents: cents.refine((n) => n !== 0, "Zero amount"),
  categoryId: z.uuid().nullable(),
  /** Category text from the file, kept as the provider category. */
  categoryText: z.string().max(120).nullable(),
  notes: z.string().max(1000).nullable(),
});
export type ImportTxRow = z.infer<typeof importTxRowSchema>;

export const importTxPayloadSchema = z.object({
  rows: z.array(importTxRowSchema).min(1).max(MAX_IMPORT_ROWS),
});

export const importBalanceRowSchema = z.object({ date: isoDate, balanceCents: cents });

/** A PDF statement's closing date, sent with its rows (see `separateStatements` in overlap.ts). */
export const statementClosesSchema = isoDate.nullable();

export const profileSchema = z.object({
  name: z.string().trim().min(1, "Name the profile").max(60),
  kind: z.enum(["transactions", "balances"]),
  accountId: z.uuid().nullable(),
  mapping: z.object({
    date: z.string().max(200),
    description: z.string().max(200),
    amount: z.string().max(200).optional(),
    debit: z.string().max(200).optional(),
    credit: z.string().max(200).optional(),
    category: z.string().max(200).optional(),
    account: z.string().max(200).optional(),
    notes: z.string().max(200).optional(),
  }),
  dateFormat: z.enum(DATE_FORMATS),
  amountMode: z.enum(["single", "debit_credit"]),
  invertAmounts: z.boolean(),
  hasHeader: z.boolean(),
  delimiter: z.enum(DELIMITERS),
  decimalComma: z.boolean(),
});
export type ImportProfileInput = z.infer<typeof profileSchema>;
