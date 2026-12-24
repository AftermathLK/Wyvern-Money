import { addDays, todayISO } from "@/lib/dates";
import { parseCsvAmountToCents } from "@/lib/money";

/**
 * Statement PDFs (plain module: browser + tests). `pdf-text.ts` reads the PDF's text layer into
 * positioned lines; this turns them into transactions and the statement's opening and closing
 * balances. There is no OCR: a scanned statement has no text layer and is reported as such.
 *
 * Banks print amounts in different ways (signed, all positive under "Deposits"/"Withdrawals"
 * headings, separate debit and credit columns, with or without a running balance). Every way that
 * fits the layout is tried, and the one where opening balance + transactions = closing balance
 * wins, so a statement that "adds up" was read correctly.
 */

export interface PdfCell {
  x: number;
  x2: number;
  text: string;
}

export interface PdfLine {
  page: number;
  /** Distance from the top of the page. */
  y: number;
  cells: PdfCell[];
  text: string;
}

export type StatementKind = "card" | "bank";
/** How the sign of each amount was decided. */
export type SignRule = "columns" | "running" | "printed" | "inverted" | "sections";

export interface StatementRow {
  /** 1-based index of the line in the statement text (for messages). */
  line: number;
  date: string;
  description: string;
  /** Our convention: negative = money leaving the account. */
  amountCents: number;
}

export interface ParsedStatement {
  kind: StatementKind;
  /** Last four digits of the account or card number, when printed. */
  last4: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** Balances as printed: a card statement shows what you owe as a positive number. */
  openingCents: number | null;
  closingCents: number | null;
  rows: StatementRow[];
  signRule: SignRule;
  /** Opening balance + transactions = closing balance. */
  reconciled: boolean;
  /** Closing − (opening + transactions), in the statement's terms, when both balances were found. */
  differenceCents: number | null;
  warnings: string[];
}

interface Token {
  t: string;
  x: number;
  x2: number;
  /** First word of its piece of text. */
  first: boolean;
}

interface Money {
  /** As printed, CR/DR applied (CR positive, DR negative). */
  cents: number;
  crdr: "CR" | "DR" | null;
  x: number;
  x2: number;
}

interface RawRow {
  line: number;
  date: { m: number; d: number; y: number | null };
  description: string;
  money: Money[];
  /** Sign of the heading the row sits under: +1 money in, −1 money out, 0 none. */
  section: number;
  /** Column layout in force for this row (from the nearest header line above it). */
  columns: Column[] | null;
}

interface Column {
  kind: "debit" | "credit" | "amount" | "balance";
  center: number;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// The whole-dollar part is optional: some banks print amounts under a dollar as ".25" / "-.10".
const MONEY_RE = /^[(+-]?\$?[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d{2}\)?-?$/;
const BALANCE_LABEL_RE =
  /\b(beginning|opening|previous|prior|starting|ending|closing|new)\b.*\bbalance\b|\bbalance (forward|brought forward|carried forward)\b|^(sub)?totals?\b/i;
const OPENING_RE = /\b(previous|beginning|opening|starting|prior)( statement)? balance\b|\bbalance (forward|brought forward|last statement)\b/i;
const CLOSING_RE = /\b(new|ending|closing)( statement)? balance\b|\bbalance this statement\b/i;
const CARD_RE = /credit card|card ?member|minimum payment|credit (access )?line|credit limit|available credit|payment due date/i;
const SECTION_IN_RE =
  /^(payments?( and| &)? (other )?credits?|(other )?credits?( and adjustments)?|deposits?( and (other )?(additions|credits))?|additions|money in|interest (earned|paid)|refunds?|electronic deposits)$/i;
const SECTION_OUT_RE =
  /^(purchases?( and (adjustments|redemptions))?|withdrawals?( and (other )?(debits|subtractions))?|(other )?debits?|checks?( paid)?|fees?( charged)?|interest charged?|cash advances?|subtractions|money out|card purchases|electronic withdrawals|atm( and debit card)? withdrawals)$/i;

const fullYear = (y: string) => (y.length === 4 ? Number(y) : Number(y) + (Number(y) < 70 ? 2000 : 1900));
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function monthOf(t: string): number | null {
  const s = t.toLowerCase().replace(/\.$/, "");
  if (s.length < 3) return null;
  const i = MONTHS.findIndex(
    (m) => s.startsWith(m) && (s.length === 3 || "january february march april may june july august september october november december".includes(s)),
  );
  return i < 0 ? null : i + 1;
}

/** A date at tokens[i]: 08/13, 08/13/26, 2026-08-13, Aug 13, Aug 13, 2026. */
function dateAt(tokens: string[], i: number): { m: number; d: number; y: number | null; used: number } | null {
  const t = tokens[i];
  if (!t) return null;
  let r = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?$/.exec(t);
  if (r) {
    const m = Number(r[1]);
    const d = Number(r[2]);
    const y = r[3] ? fullYear(r[3]) : null;
    return validDate(y ?? 2000, m, d) ? { m, d, y, used: 1 } : null;
  }
  r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (r) {
    const [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
    return validDate(y, m, d) ? { m, d, y, used: 1 } : null;
  }
  const m = monthOf(t);
  const day = tokens[i + 1] && /^(\d{1,2}),?$/.exec(tokens[i + 1]);
  if (m && day) {
    const d = Number(day[1]);
    const y = tokens[i + 2] && /^\d{4}$/.test(tokens[i + 2]) ? Number(tokens[i + 2]) : null;
    return validDate(y ?? 2000, m, d) ? { m, d, y, used: y ? 3 : 2 } : null;
  }
  return null;
}

function tokensOf(line: PdfLine): Token[] {
  const out: Token[] = [];
  for (const c of line.cells) {
    const text = c.text;
    const width = Math.max(0, c.x2 - c.x);
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const a = text.length ? m.index / text.length : 0;
      const b = text.length ? (m.index + m[0].length) / text.length : 1;
      out.push({ t: m[0], x: c.x + a * width, x2: c.x + b * width, first: m.index === 0 });
    }
  }
  return out;
}

const isMoney = (t: string) => MONEY_RE.test(t);

/** How near (in points) a minus printed as its own piece of text is to its amount. */
const SIGN_GAP = 8;
/** A minus of its own right before the amount at `k` ("-" "$12.34"), not a dash inside a description. */
function minusBefore(tokens: Token[], k: number): boolean {
  const sign = tokens[k - 1];
  return !!sign && sign.t === "-" && sign.first && tokens[k].x - sign.x2 <= SIGN_GAP;
}
const hasLetter = (s: string) => /[a-z]/i.test(s);

function moneyOf(t: string, crdr: "CR" | "DR" | null): number | null {
  const cents = parseCsvAmountToCents(t);
  if (cents === null) return null;
  if (crdr === "CR") return Math.abs(cents);
  if (crdr === "DR") return -Math.abs(cents);
  return cents;
}

/** Column headers ("Withdrawals  Deposits  Balance") on a line without amounts. */
function headerColumns(tokens: Token[]): Column[] | null {
  const cols: Column[] = [];
  let words = 0;
  for (const tk of tokens) {
    const w = tk.t.toLowerCase().replace(/[^a-z]/g, "");
    const center = (tk.x + tk.x2) / 2;
    if (/^(withdrawals?|debits?|subtractions)$/.test(w)) cols.push({ kind: "debit", center });
    else if (/^(deposits?|credits?|additions)$/.test(w)) cols.push({ kind: "credit", center });
    else if (w === "balance") cols.push({ kind: "balance", center });
    else if (w === "amount") cols.push({ kind: "amount", center });
    if (/^(date|description|details|transaction|amount|balance|withdrawals?|deposits?|debits?|credits?)$/.test(w)) words++;
  }
  return cols.length && words >= 2 ? cols : null;
}

function nearestColumn(cols: Column[], m: Money): Column {
  const c = (m.x + m.x2) / 2;
  return cols.reduce((best, col) => (Math.abs(col.center - c) < Math.abs(best.center - c) ? col : best));
}

/** How far (in points) an amount may sit from its column heading, and how far away text beside the table starts. */
const COLUMN_REACH = 30;
const BESIDE_GAP = 12;

/**
 * Where a row's own text ends. A box beside the table (a card's rewards summary) prints on the same
 * lines, after the amounts: what follows the amount under the last column heading isn't part of the row.
 */
function rowEnd(tokens: Token[], from: number, columns: Column[] | null): number {
  if (!columns) return tokens.length;
  const last = Math.max(...columns.map((c) => c.center));
  for (let k = from; k < tokens.length; k++) {
    if (!isMoney(tokens[k].t) || Math.abs((tokens[k].x + tokens[k].x2) / 2 - last) > COLUMN_REACH) continue;
    let end = k + 1;
    while (end < tokens.length && /^(CR|DR|-)$/i.test(tokens[end].t) && tokens[end].x - tokens[end - 1].x2 < BESIDE_GAP) end++;
    const beside = tokens.slice(end);
    if (beside.length && beside[0].x - tokens[end - 1].x2 >= BESIDE_GAP && !beside.every((b) => isMoney(b.t) || /^(CR|DR|-|\$)$/i.test(b.t))) return end;
  }
  return tokens.length;
}

/** Split a row's amounts into (debit, credit, amount, balance) using the header columns or their count. */
function rowParts(r: RawRow): { amount: Money | null; debit: Money | null; credit: Money | null; balance: Money | null } {
  const parts = { amount: null as Money | null, debit: null as Money | null, credit: null as Money | null, balance: null as Money | null };
  if (r.columns && r.columns.length > 1) {
    for (const m of r.money) {
      const col = nearestColumn(r.columns, m);
      if (parts[col.kind]) return positional(r.money);
      parts[col.kind] = m;
    }
    return parts;
  }
  return positional(r.money);
}

function positional(money: Money[]) {
  return { amount: money[0] ?? null, debit: null, credit: null, balance: money.length > 1 ? money[money.length - 1] : null };
}

/** The statement's period, from a "08/05/26 - 09/04/26" / "January 1, 2026 through January 31, 2026" pair. */
function findPeriod(lines: PdfLine[]): { start: string; end: string } | null {
  for (const line of lines) {
    const tokens = line.text.split(/\s+/).flatMap((t) => {
      const both = /^(\d{1,2}\/\d{1,2}\/\d{2,4})[-–](\d{1,2}\/\d{1,2}\/\d{2,4})$/.exec(t);
      return both ? [both[1], "-", both[2]] : [t];
    });
    const found: { at: number; end: number; iso: string }[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const d = dateAt(tokens, i);
      if (d?.y) {
        found.push({ at: i, end: i + d.used, iso: iso(d.y, d.m, d.d) });
        i += d.used - 1;
      }
    }
    for (let k = 0; k + 1 < found.length; k++) {
      const between = tokens
        .slice(found[k].end, found[k + 1].at)
        .join(" ")
        .toLowerCase();
      if (!/^(-|–|to|through|thru|and)?$/.test(between)) continue;
      const span = (Date.parse(found[k + 1].iso) - Date.parse(found[k].iso)) / 86_400_000;
      if (span >= 1 && span <= 120) return { start: found[k].iso, end: found[k + 1].iso };
    }
  }
  return null;
}

/** "Statement Date: 09/04/26" / "Closing Date 09/04/2026". */
function findStatementDate(lines: PdfLine[]): string | null {
  for (const line of lines) {
    const at = line.text.search(/statement (closing )?date|closing date|statement ending/i);
    if (at < 0) continue;
    const tokens = line.text.slice(at).split(/\s+/);
    for (let i = 0; i < tokens.length; i++) {
      const d = dateAt(tokens, i);
      if (d?.y) return iso(d.y, d.m, d.d);
    }
  }
  return null;
}

/**
 * A statement that prints its closing date and "Days in Billing Cycle 31" but no period (some store
 * cards): the first day of the cycle.
 */
function cycleStart(text: string, end: string): string | null {
  const days = Number(/\bdays in (?:this |the )?(?:billing|statement) (?:cycle|period)\b[^\d\n]{0,10}(\d{1,3})$/im.exec(text)?.[1]);
  return days >= 2 && days <= 120 ? addDays(end, 1 - days) : null;
}

function findLast4(text: string): string | null {
  const r = /\b(?:account|card)\s*(?:(?:number|no\.?|#)(?:\s*ending\s*in)?|ending\s*in)\s*:?\s*([x*•\d][x*•\d\s-]{2,30})/i.exec(text);
  if (!r) return null;
  const digits = r[1].replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** Every printed balance after a label on the same line. */
function balancesAfter(lines: PdfLine[], re: RegExp): number[] {
  const out: number[] = [];
  for (const line of lines) {
    const m = re.exec(line.text);
    if (!m) continue;
    const rest = line.text.slice(m.index + m[0].length).split(/\s+/).filter(Boolean);
    const tokens = tokensOf(line).slice(-rest.length);
    for (let i = 0; i < rest.length; i++) {
      if (!isMoney(rest[i])) continue;
      const crdr = /^(CR|DR)$/i.test(rest[i + 1] ?? "") ? (rest[i + 1].toUpperCase() as "CR" | "DR") : null;
      const v = moneyOf(rest[i], crdr);
      if (v !== null) out.push(!crdr && minusBefore(tokens, i) ? -Math.abs(v) : v);
      break;
    }
  }
  return out;
}

/** Year for a row printed without one: the one that puts it inside (or just before) the statement period. */
function rowYear(m: number, d: number, start: string | null, end: string | null): number {
  const endT = Date.parse(end ?? start!);
  const startT = start ? Date.parse(start) : endT - 35 * 86_400_000;
  const y = new Date(endT).getUTCFullYear();
  let best = y;
  let bestGap = Infinity;
  for (const cand of [y, y - 1, y + 1]) {
    if (!validDate(cand, m, d)) continue;
    const t = Date.UTC(cand, m - 1, d);
    const gap = t < startT ? startT - t : t > endT ? (t - endT) * 2 : 0;
    if (gap < bestGap) {
      best = cand;
      bestGap = gap;
    }
  }
  return best;
}

export function parseStatement(lines: PdfLine[], fileName = "", today = todayISO()): ParsedStatement {
  const text = lines.map((l) => l.text).join("\n");
  const warnings: string[] = [];
  const kind: StatementKind = CARD_RE.test(text) ? "card" : "bank";
  const period = findPeriod(lines);
  const periodEnd = period?.end ?? findStatementDate(lines);
  const periodStart = period?.start ?? (periodEnd ? cycleStart(text, periodEnd) : null);
  const fileDate = /(20\d{2})-?(\d{2})-?(\d{2})/.exec(fileName);
  const yearRef = periodEnd ?? (fileDate && validDate(+fileDate[1], +fileDate[2], +fileDate[3]) ? iso(+fileDate[1], +fileDate[2], +fileDate[3]) : null);
  if (!periodEnd) warnings.push("The statement period wasn't found, so no balances are recorded from it.");

  // Rows: a line that starts with a date and ends with one to three amounts (before any box beside the table).
  const raw: RawRow[] = [];
  let section = 0;
  let columns: Column[] | null = null;
  lines.forEach((line, idx) => {
    const tokens = tokensOf(line);
    const words = tokens.map((t) => t.t);
    const first = dateAt(words, 0);
    if (!first) {
      const plain = line.text.trim().replace(/\s+/g, " ").replace(/[:.]$/, "");
      if (!words.some(isMoney)) {
        const cols = headerColumns(tokens);
        if (cols) columns = cols;
        if (SECTION_IN_RE.test(plain)) section = 1;
        else if (SECTION_OUT_RE.test(plain)) section = -1;
      }
      return;
    }
    let i = first.used;
    // A second leading date is the posting date.
    const second = dateAt(words, i);
    if (second) i += second.used;
    const money: Money[] = [];
    let j = rowEnd(tokens, i, columns);
    // A credit's minus can be a piece of text of its own, after the amount (some store cards: "$ 25.00 -")
    // or before it (other cards: "- $12.34", in the loop below).
    if (words[j - 1] === "-" && j - 2 > i && isMoney(words[j - 2])) {
      const cents = moneyOf(words[j - 2], null);
      if (cents !== null) {
        money.unshift({ cents: -Math.abs(cents), crdr: null, x: tokens[j - 2].x, x2: tokens[j - 2].x2 });
        j -= 2;
      }
    }
    while (j > i && money.length < 3) {
      let crdr: "CR" | "DR" | null = null;
      if (/^(CR|DR)$/i.test(words[j - 1]) && j - 1 > i && isMoney(words[j - 2])) {
        crdr = words[j - 1].toUpperCase() as "CR" | "DR";
        j--;
      }
      if (words[j - 1] === "$" && j - 1 > i) {
        j--;
        continue;
      }
      if (!isMoney(words[j - 1])) break;
      const cents = moneyOf(words[j - 1], crdr);
      if (cents === null) break;
      money.unshift({ cents, crdr, x: tokens[j - 1].x, x2: tokens[j - 1].x2 });
      j--;
      const start = words[j - 1] === "$" ? j - 1 : j;
      if (start - 1 > i && minusBefore(tokens, start)) {
        if (!crdr) money[0].cents = -Math.abs(cents);
        j = start - 1;
      }
    }
    while (j > i && words[j - 1] === "$") j--;
    const description = words.slice(i, j).join(" ").trim();
    if (!money.length || !hasLetter(description) || BALANCE_LABEL_RE.test(description)) return;
    raw.push({ line: idx + 1, date: first, description: description.slice(0, 500), money, section, columns });
  });

  const openings = [...new Set(balancesAfter(lines, OPENING_RE))];
  const closings = [...new Set(balancesAfter(lines, CLOSING_RE))];
  if (openings.length > 1 || closings.length > 1)
    warnings.push("This statement seems to cover more than one account: check that the rows belong to one account.");

  // Without any year on it, a statement is read as this year's; one with a February 29, as the last leap year's.
  let thisYear = Number(today.slice(0, 4));
  if (raw.some((r) => r.date.y === null && r.date.m === 2 && r.date.d === 29)) while (!validDate(thisYear, 2, 29)) thisYear--;
  const dated = raw.map((r) => {
    let y = r.date.y ?? (yearRef ? rowYear(r.date.m, r.date.d, periodStart, yearRef) : thisYear);
    // No year around the statement's has that day: the latest one before it that does.
    while (!validDate(y, r.date.m, r.date.d)) y--;
    return { ...r, iso: iso(y, r.date.m, r.date.d) };
  });
  if (!yearRef && raw.some((r) => !r.date.y)) warnings.push("No statement date was found, so dates without a year were put in this year.");
  if (period && periodStart && dated.length) {
    const outside = dated.filter((r) => r.iso > (periodEnd as string) || r.iso < addDays(periodStart as string, -45)).length;
    if (outside) warnings.push(`${outside} row${outside === 1 ? " is" : "s are"} dated outside the statement period.`);
  }

  // Our sign (+ = money in) per rule; null when the rule doesn't fit this layout.
  const parts = dated.map(rowParts);
  const fallback: SignRule = kind === "card" ? "inverted" : "printed";
  const signed = (rule: SignRule): number[] | null => {
    switch (rule) {
      case "printed":
        return parts.map((p) => (p.amount ?? p.debit ?? p.credit)!.cents);
      case "inverted":
        return parts.map((p) => {
          const m = (p.amount ?? p.debit ?? p.credit)!;
          return m.crdr ? m.cents : -m.cents;
        });
      case "columns": {
        if (!parts.some((p) => p.debit || p.credit)) return null;
        return parts.map((p) => {
          if (p.credit || p.debit) return Math.abs(p.credit?.cents ?? 0) - Math.abs(p.debit?.cents ?? 0);
          return p.amount!.cents;
        });
      }
      case "sections": {
        if (!dated.some((r) => r.section !== 0)) return null;
        const base = signed(fallback)!;
        return parts.map((p, k) => {
          const m = (p.amount ?? p.debit ?? p.credit)!;
          return dated[k].section === 0 || m.crdr ? base[k] : dated[k].section * Math.abs(m.cents);
        });
      }
      case "running": {
        if (parts.filter((p) => p.balance).length < Math.max(2, parts.length * 0.6)) return null;
        const base = signed(parts.some((p) => p.debit || p.credit) ? "columns" : fallback)!;
        // The balance moves with money in on a bank statement and against it on a card statement.
        const dir = kind === "card" ? -1 : 1;
        let prev: number | null = openings[0] ?? null;
        return parts.map((p, k) => {
          const amount = Math.abs((p.amount ?? p.debit ?? p.credit)!.cents);
          let out = base[k];
          if (p.balance && prev !== null) {
            const diff = (p.balance.cents - prev) * dir;
            if (Math.abs(diff) === amount) out = diff;
          }
          if (p.balance) prev = p.balance.cents;
          return out;
        });
      }
    }
  };

  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const diffFor = (open: number, close: number, xs: number[]) => (kind === "card" ? close - (open - total(xs)) : close - (open + total(xs)));
  const order: SignRule[] = ["columns", "running", fallback, "sections", fallback === "inverted" ? "printed" : "inverted"];
  const candidates = order.map((rule) => ({ rule, xs: signed(rule) })).filter((c): c is { rule: SignRule; xs: number[] } => !!c.xs);

  let pick = candidates[0];
  let opening: number | null = openings[0] ?? null;
  let closing: number | null = closings[0] ?? null;
  let difference: number | null = null;
  if (openings.length && closings.length && candidates.length) {
    let best: { c: (typeof candidates)[number]; o: number; cl: number; diff: number } | null = null;
    for (const c of candidates) {
      for (const o of openings) {
        for (const cl of closings) {
          const diff = diffFor(o, cl, c.xs);
          if (!best || Math.abs(diff) < Math.abs(best.diff)) best = { c, o, cl, diff };
        }
      }
    }
    pick = best!.c;
    opening = best!.o;
    closing = best!.cl;
    difference = best!.diff;
  } else if (candidates.length) {
    // No balances to check against: prefer what the layout says outright.
    pick =
      candidates.find((c) => c.rule === "columns") ??
      candidates.find((c) => c.rule === "running") ??
      candidates.find((c) => c.rule === "sections" && parts.every((p) => (p.amount?.cents ?? 0) >= 0)) ??
      candidates.find((c) => c.rule === fallback)!;
  }

  // Whether it adds up is `reconciled` / `differenceCents`; warnings are about everything else. A
  // $0.00 line (a waived membership fee) isn't a transaction: the import refuses zero amounts.
  const rows: StatementRow[] = dated
    .map((r, k) => ({ line: r.line, date: r.iso, description: r.description, amountCents: pick ? pick.xs[k] : 0 }))
    .filter((r) => r.amountCents !== 0);
  return {
    kind,
    last4: findLast4(text),
    periodStart,
    periodEnd,
    openingCents: opening,
    closingCents: closing,
    rows,
    signRule: pick?.rule ?? fallback,
    reconciled: difference === 0 && rows.length > 0,
    differenceCents: difference,
    warnings,
  };
}
