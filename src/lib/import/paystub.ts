import { diffDays, type ISODate } from "@/lib/dates";
import { parseCsvAmountToCents, type Cents } from "@/lib/money";
import type { PdfLine } from "./statement";

/**
 * Paystubs (plain module: browser + server + tests). Reads the figures a paystub prints: gross and
 * net pay, the taxes withheld, the deductions before and after tax, pay that is part of gross but
 * isn't paid out or isn't taxed, each for this period and the year to date, and how the net pay was
 * split between accounts. The text comes from the PDF's text layer (read in the browser, with
 * positions) or from Paperless-ngx's OCR (plain lines, spaces collapsed). Nothing here is stored; a
 * person reviews the result before it is saved.
 *
 * Payroll providers lay stubs out differently: label then amounts ("Federal Income Tax -215.40
 * 5,169.60"), two boxes side by side on one line, amounts under "This period" / "Year to date"
 * headings (sometimes on two lines: "This" above "Period"), or a summary table (a row of headings,
 * then a "Current" and a "YTD" row). Each line is cut into label + amounts segments; the label and the
 * box it sits in ("Pre Tax Deductions", "After Tax Deductions", "Earnings") decide the figure, the
 * headings (when there are positions) or the order decide current vs year to date. A direct-deposit
 * advice that prints its net pay as $0.00 (nothing left to pay by check) takes it from the deposits.
 */

export const PAYSTUB_FIELDS = [
  "gross",
  "net",
  "federal",
  "state",
  "local",
  "socialSecurity",
  "medicare",
  "otherTax",
  "retirement",
  "hsa",
  "medical",
  "dental",
  "vision",
  "benefits",
  "roth",
  "afterTax",
  "imputed",
  "employerHsa",
  "untaxed",
] as const;
export type PaystubField = (typeof PAYSTUB_FIELDS)[number];

export const PAYSTUB_FIELD_LABELS: Record<PaystubField, string> = {
  gross: "Gross pay",
  net: "Net pay",
  federal: "Federal income tax",
  state: "State income tax",
  local: "Local tax",
  socialSecurity: "Social Security",
  medicare: "Medicare",
  otherTax: "Other payroll tax",
  retirement: "401(k) / pre-tax retirement",
  hsa: "HSA",
  medical: "Health insurance",
  dental: "Dental insurance",
  vision: "Vision insurance",
  benefits: "Other pre-tax (FSA, commuter, life…)",
  roth: "Roth / after-tax retirement",
  afterTax: "Other after-tax (life insurance, dues…)",
  imputed: "Imputed income (group-term life…)",
  employerHsa: "Employer HSA contribution",
  untaxed: "Untaxed pay (reimbursements…)",
};

/** The figures in the order and groups the review form shows them. */
export const PAYSTUB_GROUPS: { label: string | null; hint?: string; fields: readonly PaystubField[] }[] = [
  { label: null, fields: ["gross", "net"] },
  { label: "Taxes", fields: ["federal", "state", "local", "socialSecurity", "medicare", "otherTax"] },
  { label: "Before tax", fields: ["retirement", "hsa", "medical", "dental", "vision", "benefits"] },
  { label: "After tax", fields: ["roth", "afterTax"] },
  { label: "Other pay", hint: "in gross but not paid to you, or paid but not taxed", fields: ["imputed", "employerHsa", "untaxed"] },
];

/**
 * What stands between gross and net pay: every tax and deduction, plus pay that gross counts but
 * nobody pays out (imputed income, the employer's HSA money). Untaxed pay (reimbursements) is paid.
 */
export const DEDUCTION_FIELDS: readonly PaystubField[] = PAYSTUB_FIELDS.filter((f) => f !== "gross" && f !== "net" && f !== "untaxed");

export interface PaystubFigure {
  current: Cents | null;
  ytd: Cents | null;
}
export type PaystubFigures = Record<PaystubField, PaystubFigure>;

/** One account the net pay went to, as the stub prints it. */
export interface PaystubDepositLine {
  /** The account number's last digits (up to four), when printed. */
  last4: string | null;
  cents: Cents;
}

/** One line of the earnings box: what the pay was for, as the stub prints it. */
export interface PaystubEarning {
  label: string;
  /** Hours (or units) and the rate per hour, as decimal strings, when printed. */
  hours: string | null;
  rate: string | null;
  /** This period (negative when pay is taken back), and the year to date. */
  cents: Cents | null;
  ytd: Cents | null;
  /** A reimbursement, or pay the stub marks as excluded from taxable wages. */
  untaxed: boolean;
}

export interface ParsedPaystub {
  employer: string | null;
  payDate: ISODate | null;
  periodStart: ISODate | null;
  periodEnd: ISODate | null;
  figures: PaystubFigures;
  /** Where the net pay went, when the stub lists the accounts (empty otherwise). */
  deposits: PaystubDepositLine[];
  /** The earnings box's lines (regular pay, overtime, bonuses…), only when they add up to the gross pay. */
  earnings: PaystubEarning[];
  /** The stub prints year-to-date amounts. */
  hasYtd: boolean;
  /** How many of the figures were found (this period or year to date). */
  found: number;
}

/** A line of text, with its cells' positions when it came from a PDF. */
export interface PaystubLine {
  text: string;
  cells?: { x: number; x2: number; text: string }[];
}

export const emptyFigures = (): PaystubFigures =>
  Object.fromEntries(PAYSTUB_FIELDS.map((f) => [f, { current: null, ytd: null }])) as PaystubFigures;

/** PDF lines as paystub lines (cells kept for their positions; text with wide gaps as double spaces). */
export function paystubLinesFromPdf(lines: PdfLine[]): PaystubLine[] {
  return lines.map((l) => ({ text: l.cells.map((c) => c.text).join("  "), cells: l.cells }));
}

/** OCR text (Paperless's `content`) as paystub lines. */
export function paystubLinesFromText(text: string): PaystubLine[] {
  return text
    .split(/\r?\n/)
    .map((t) => t.replace(/\t/g, "  ").trimEnd())
    .filter((t) => t.trim())
    .map((t) => ({ text: t }));
}

/** gross − net − everything between them, as printed (reimbursements paid on top of gross leave minus themselves). */
function restOf(f: PaystubFigures, part: "current" | "ytd"): Cents | null {
  const gross = f.gross[part];
  const net = f.net[part];
  if (gross === null || net === null) return null;
  let rest = gross - net;
  for (const k of DEDUCTION_FIELDS) rest -= f[k][part] ?? 0;
  return rest;
}

/**
 * gross − net − everything between them, this period: 0 when the stub adds up; null without gross or
 * net. Some stubs count reimbursements in gross pay and some pay them on top of it: both add up.
 */
export function unaccountedCents(f: PaystubFigures): Cents | null {
  const rest = restOf(f, "current");
  const untaxed = f.untaxed.current ?? 0;
  return rest !== null && untaxed > 0 && rest === -untaxed ? 0 : rest;
}

/**
 * Whether the stub's gross pay counts its untaxed pay (reimbursements), going by its own sums, the
 * year to date first: gross less everything between leaves the net pay (it does) or the net pay
 * less the untaxed pay (it's paid on top). Null when there is none or the sums fit neither.
 */
export function grossCountsUntaxed(f: PaystubFigures): boolean | null {
  for (const part of ["ytd", "current"] as const) {
    const untaxed = f.untaxed[part] ?? 0;
    const rest = restOf(f, part);
    if (untaxed <= 0 || rest === null) continue;
    const counted = Math.abs(rest);
    const onTop = Math.abs(rest + untaxed);
    // A small line missing (a one-time purchase) still shows which of the two it is.
    if (Math.min(counted, onTop) * 4 <= untaxed) return counted <= onTop;
  }
  return null;
}

/**
 * Whether the earnings lines come to the gross pay, this period. Pay that isn't paid out (imputed
 * income, the employer's HSA money) and reimbursements may be listed beside the gross pay or in it.
 */
export function earningsAddUp(lines: readonly PaystubEarning[], f: PaystubFigures): boolean {
  const gross = f.gross.current;
  if (gross === null || !lines.length) return false;
  const sum = (list: readonly PaystubEarning[]) => list.reduce((s, e) => s + (e.cents ?? 0), 0);
  const noncash = (e: PaystubEarning) => ["imputed", "employerHsa"].includes(classifyPaystubLabel(e.label, { section: "earnings" }) ?? "");
  const all = sum(lines);
  const untaxed = sum(lines.filter((e) => e.untaxed));
  const memo = sum(lines.filter((e) => !e.untaxed && noncash(e)));
  return [all, all - untaxed, all - memo, all - untaxed - memo].includes(gross);
}

/* ------------------------------------------------------------------------------------------------ */
/* Boxes                                                                                            */
/* ------------------------------------------------------------------------------------------------ */

/** The box a line sits in: it decides pre- vs after-tax, and what an earnings line means. */
export type PaystubSection = "earnings" | "tax" | "pretax" | "aftertax" | "deductions" | "employer" | "other";

const SECTION_HEADINGS: [RegExp, PaystubSection][] = [
  [/^(?:pre[- ]?tax|before[- ]?tax)(?: deductions?)?$/, "pretax"],
  [/^(?:after[- ]?tax|post[- ]?tax)(?: deductions?)?$/, "aftertax"],
  [/^(?:(?:employee )?tax(?:es)?(?: deductions?| withheld| withholdings?)?|statutory(?: deductions?)?|withholdings?)$/, "tax"],
  [/^(?:other |voluntary |employee )?deductions?$/, "deductions"],
  [/^(?:employee )?tax(?:es)? ?(?:\/|&|and) ?deductions?$/, "deductions"],
  [/^(?:earnings|hours and earnings|current earnings|gross earnings|pay|other pay)$/, "earnings"],
  [/^(?:employer|company|er)\b.*(?:benefits?|contributions?|paid|match)$/, "employer"],
  [/^(?:accruals?|time off|leave(?: balances?)?|benefit totals?|memo|(?:net )?pay distribution|direct deposits?|deposits?|distribution|messages?)$/, "other"],
];

/** Column words that may trail a box's heading ("Accruals  Balance", "Taxes  Current  YTD"). */
const COLUMN_WORDS = /\s+(?:balance|amount|current|ytd|this period|year[- ]to[- ]date|period|hours|rate|units|used|available|taken|earned)$/;

export function sectionOf(raw: string): PaystubSection | null {
  let l = raw
    .toLowerCase()
    .replace(/[:*#_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 4 && COLUMN_WORDS.test(l); i++) l = l.replace(COLUMN_WORDS, "");
  if (!l || l.length > 40) return null;
  for (const [re, s] of SECTION_HEADINGS) if (re.test(l)) return s;
  return null;
}

/** A box's name inside a line of column headings ("Earnings  Rate  Hours  This Period  YTD"). */
function sectionWord(raw: string): PaystubSection | null {
  const exact = sectionOf(raw);
  if (exact) return exact;
  const words = raw.toLowerCase().replace(/[^a-z\- ]/g, " ").split(/\s+/).filter(Boolean);
  for (const w of [words[0], words[words.length - 1]]) {
    if (w === "earnings") return "earnings";
    if (w === "deductions") return "deductions";
    if (w === "taxes" || w === "withholdings") return "tax";
  }
  return null;
}

/**
 * A line that is only two boxes' headings, spaces collapsed ("EARNINGS TAXES/DEDUCTIONS"): the boxes
 * in order. One heading of several words ("Pre Tax Deductions") isn't two.
 */
function headingRun(text: string): PaystubSection[] | null {
  const words = text.trim().split(/\s+/);
  if (words.length < 2 || words.length > 8 || /\d/.test(text) || sectionOf(text)) return null;
  for (let i = 1; i < words.length; i++) {
    const first = sectionOf(words.slice(0, i).join(" "));
    const second = sectionOf(words.slice(i).join(" "));
    if (first === "earnings" && second) return [first, second];
  }
  return null;
}

/** "Tax Deductions LIFE INS SUPP" (two boxes on one OCR line): the heading, then the rest. */
const HEADING_PREFIX = /^((?:pre[- ]?tax|before[- ]?tax|after[- ]?tax|post[- ]?tax|tax|other|voluntary|statutory)\s+deductions?)\s+(\S.*)$/i;

/* ------------------------------------------------------------------------------------------------ */
/* Labels                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

const STATES =
  "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|" +
  "illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|" +
  "nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|" +
  "rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming";
/** A state's name alone is its income tax under a taxes heading ("ARIZONA 123.45"). */
const STATE_NAME_RE = new RegExp(`^(?:${STATES})(?: state)?(?: (?:inc|income|withholding|withholdng|withhold|w/?h|tax|it|sit|swt))*$`);
const RETIREMENT_WORDS = /401 ?\(?k\)?|403 ?\(?b\)?|\b457\b|retire|pension|\btsp\b|deferred comp|\bdef comp\b|simple ira/;
const HSA_WORDS = /\bhsa\b|h(?:ea)?lth ?(?:care)? ?(?:sav|svg)/;

export interface LabelContext {
  /** The box the line sits in, when known. */
  section?: PaystubSection | null;
  /** The stub marks pay excluded from taxable wages with "*", and this label carries it. */
  starredUntaxed?: boolean;
}

/** An earnings line: only pay that gross counts but isn't paid out or isn't taxed is a figure. */
function earningsField(l: string, starredUntaxed: boolean): PaystubField | null {
  if (/group (?:term )?life|\bgtl\b|imputed|\bimp inc\b|domestic partner/.test(l)) return "imputed";
  if (HSA_WORDS.test(l)) return "employerHsa";
  if (/reimb|expense|per diem|mileage|non.?tax/.test(l) || starredUntaxed) return "untaxed";
  return null;
}

/** Which figure a label names; null for everything else (regular pay, employer contributions, …). */
export function classifyPaystubLabel(raw: string, ctx: LabelContext = {}): PaystubField | null {
  const section = ctx.section ?? null;
  const l = raw
    .toLowerCase()
    .replace(/[:*#]/g, " ")
    .replace(/\b(ytd|year[- ]to[- ]date|this period|current|amount)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[a-z]/.test(l)) return null;
  // Wage bases, counts and balances, not money withheld.
  if (/taxable|subject|exempt|allowance|\brate\b|hours|balance|accru|\bpto\b|vacation|sick|\bgross[- ]up\b/.test(l)) return null;
  if (/^total\b/.test(l) && !/gross|net|earnings/.test(l)) return null;
  if (/\bnet\b/.test(l) && /\bnet( pay| check| amount| earnings| deposit)?$|^net\b|take.?home/.test(l)) return "net";
  if (/take.?home/.test(l)) return "net";
  if (/\bgross\b/.test(l) || /^(total )?earnings( total)?$/.test(l)) return "gross";
  if (section === "other" || section === "employer") return null;
  const earnings = section === "earnings";
  if (earnings) {
    const e = earningsField(l, !!ctx.starredUntaxed);
    if (e) return e;
    // Pay named like a tax ("Federal Holiday", "Medical Leave Pay") is pay.
    if (/holiday|\bpay\b|leave|bonus|overtime|shift|premium|diff/.test(l)) return null;
  }
  // The employer's side (match, company-paid benefits) never comes out of pay.
  if (/\b(er|employer|company|match(ing)?)\b|co\.? paid|employer paid/.test(l)) return null;
  if (/medicare|fica.?med|\bmedi\b/.test(l)) return "medicare";
  if (/\bmed\b/.test(l) && !/ins|dent|vis|health|plan|pre|post/.test(l) && /fed|\/ee|\bee\b|tax|fica/.test(l)) return "medicare";
  if (/social sec|soc\.? sec|oasdi|\bss\b|\bfica\b/.test(l)) return "socialSecurity";
  if (/\bsdi\b|state disab|\bpfml\b|\bpfl\b|paid (family|leave)|family leave|\bfli\b|\bsui\b|\bsuta\b|unemploy|\bvpdi\b|workers'? ?comp|cares fund|long.?term care|\bltc\b/.test(l)) {
    return "otherTax";
  }
  if (HSA_WORDS.test(l)) return "hsa";
  const after = section === "aftertax";
  // A loan repayment comes out of net pay like any after-tax deduction.
  if (/loan|repay/.test(l)) return earnings ? null : "afterTax";
  if (/roth/.test(l) || (RETIREMENT_WORDS.test(l) && (after || /after.?tax|post.?tax/.test(l)))) return "roth";
  if (RETIREMENT_WORDS.test(l)) return "retirement";
  if (/\bcity\b|\blocal\b|county|school dist|\bsd\b|\blst\b|municip|occupational|\beit\b|wage tax|yonkers|\bnyc\b|borough|township/.test(l)) {
    return "local";
  }
  if (/federal|\bfed\b|\bfit\b|\bfitw\b|\bfwt\b/.test(l)) return "federal";
  if (/\bstate\b|\bsit\b|\bsitw\b|\bswt\b/.test(l) || /^[a-z]{2} (state |st )?(inc|income|withh|w\/?h|tax|it\b|sit|swt)/.test(l)) return "state";
  if (STATE_NAME_RE.test(l)) return "state";
  // Past the taxes and retirement (an earnings box misread), nothing on an earnings line is a deduction.
  if (earnings) return null;
  if (/dental|\bdent\b|\bdntl\b/.test(l)) return after ? "afterTax" : "dental";
  if (/vision|\bvis\b|\bvsn\b|optical/.test(l)) return after ? "afterTax" : "vision";
  if (/medical|\bmed\b|health|hlth|\bhmo\b|\bppo\b|\bhdhp\b/.test(l) && !/life|disab|accident|critical|hospital|cancer/.test(l)) {
    return after ? "afterTax" : "medical";
  }
  if (/\bfsa\b|flex(ible)? spend|dependent care|\bdcap\b|\bdcfsa\b|section 125|sec\.? 125|\bs125\b|cafeteria|\bhra\b|transit|parking|commuter/.test(l)) {
    return after ? "afterTax" : "benefits";
  }
  if (
    /life|disab|\bstd\b|ad ?& ?d|accident|critical|hospital|cancer|legal|union|dues|garnish|charit|gift|donat|united way|levy|support|\bvol\b|voluntary|insurance|\bins\b|\bpet\b|identity|\bespp\b|stock purchase|savings bond|uniform/.test(
      l,
    )
  ) {
    return section === "pretax" ? "benefits" : "afterTax";
  }
  return null;
}

/**
 * The figure a label names when the box isn't certain (an OCR line with one box of two): the one
 * every possible box agrees on, else what the label says on its own.
 */
function classifyIn(label: string, sections: readonly (PaystubSection | null)[], starredUntaxed: boolean): PaystubField | null {
  if (sections.length <= 1) return classifyPaystubLabel(label, { section: sections[0] ?? null, starredUntaxed });
  const got = new Set(sections.map((s) => classifyPaystubLabel(label, { section: s, starredUntaxed })).filter((f): f is PaystubField => f !== null));
  if (got.size === 1) return [...got][0];
  if (!got.size) return null;
  return classifyPaystubLabel(label, { section: null, starredUntaxed });
}

/* ------------------------------------------------------------------------------------------------ */
/* Amounts and segments                                                                             */
/* ------------------------------------------------------------------------------------------------ */

const MONEY_RE = /^[(+-]?\$?[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d{2}\)?-?$/;
/** Numbers that end a label without being money (rates and hours: 25.0000, 80.000). */
const NUMBER_RE = /^[(+-]?\$?[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d+\)?-?$/;
/** Words this far apart (PDF points) belong to different boxes. */
const BOX_GAP = 30;

interface Token {
  t: string;
  x: number | null;
  x2: number | null;
}

function tokensOf(line: PaystubLine): Token[] {
  if (!line.cells?.length) return line.text.split(/\s+/).filter(Boolean).map((t) => ({ t, x: null, x2: null }));
  const out: Token[] = [];
  for (const c of line.cells) {
    const width = Math.max(0, c.x2 - c.x);
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(c.text))) {
      const a = c.text.length ? m.index / c.text.length : 0;
      const b = c.text.length ? (m.index + m[0].length) / c.text.length : 1;
      out.push({ t: m[0], x: c.x + a * width, x2: c.x + b * width });
    }
  }
  return out;
}

interface Segment {
  label: string;
  /** Where the label starts (PDF points), null for OCR text. */
  x: number | null;
  money: { cents: Cents; center: number | null }[];
  /** Every number after the label as printed (hours and rates too), in order. */
  nums: { text: string; center: number | null }[];
}

/**
 * Label words followed by amounts. A word after an amount starts the next segment (side-by-side
 * boxes), and so does a word far from the one before it (a box with no amounts on this line).
 */
function segmentsOf(tokens: Token[]): Segment[] {
  const out: Segment[] = [];
  let label: string[] = [];
  let x: number | null = null;
  let money: Segment["money"] = [];
  let nums: Segment["nums"] = [];
  let lastX2: number | null = null;
  const flush = () => {
    if (label.length || money.length) out.push({ label: label.join(" "), x, money, nums });
    label = [];
    x = null;
    money = [];
    nums = [];
  };
  for (const tk of tokens) {
    const t = tk.t === "$" ? "" : tk.t;
    if (!t) continue;
    const far = tk.x !== null && lastX2 !== null && tk.x - lastX2 > BOX_GAP;
    lastX2 = tk.x2;
    if (NUMBER_RE.test(t)) {
      const center = tk.x === null || tk.x2 === null ? null : (tk.x + tk.x2) / 2;
      nums.push({ text: t, center });
      if (MONEY_RE.test(t)) {
        const cents = parseCsvAmountToCents(t);
        if (cents !== null) money.push({ cents: Math.abs(cents), center });
      } else if (!money.length) {
        money.push({ cents: Number.NaN, center: null }); // a rate or hours: ends the label, isn't money
      }
      continue;
    }
    if (money.length || (far && label.length)) flush();
    if (!label.length) x = tk.x;
    label.push(t);
  }
  flush();
  // "Tax Deductions LIFE INS SUPP 5.00": a box's heading run into the next box's line (OCR text).
  const split: Segment[] = [];
  for (const s of out) {
    const m = HEADING_PREFIX.exec(s.label);
    if (m && s.x === null) split.push({ label: m[1], x: null, money: [], nums: [] }, { label: m[2], x: null, money: s.money, nums: s.nums });
    else split.push(s);
  }
  return split.map((s) => ({ ...s, money: s.money.filter((m) => !Number.isNaN(m.cents)) }));
}

type ColumnKind = "current" | "ytd" | "rate" | "hours";
interface Column {
  kind: ColumnKind;
  center: number;
}

const COLUMN_RE = /this period|current|amount|period|year[- ]to[- ]date|ytd|\brate\b|hours|units|\bqty\b/gi;
const columnKind = (s: string): ColumnKind => (/ytd|year/i.test(s) ? "ytd" : /rate/i.test(s) ? "rate" : /hours|units|qty/i.test(s) ? "hours" : "current");

/** A line of column headings: no amounts, a year-to-date heading and a this-period one. */
function isHeadingText(text: string): boolean {
  return !/\d\.\d{2}\b/.test(text) && /\bytd\b|year[- ]to[- ]date/i.test(text) && /this period|current|amount|\bperiod\b/i.test(text);
}

/** "This period  Year to date" (or "Current  YTD", or "Period" under "This") with positions; several boxes may share a line. */
function headingColumns(line: PaystubLine): Column[] | null {
  if (!line.cells?.length || !isHeadingText(line.text)) return null;
  const cols: Column[] = [];
  for (const c of line.cells) {
    COLUMN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    const width = Math.max(0, c.x2 - c.x);
    while ((m = COLUMN_RE.exec(c.text))) {
      const a = c.text.length ? m.index / c.text.length : 0;
      const b = c.text.length ? (m.index + m[0].length) / c.text.length : 1;
      cols.push({ kind: columnKind(m[0]), center: c.x + ((a + b) / 2) * width });
    }
  }
  return cols.some((c) => c.kind === "ytd") && cols.some((c) => c.kind === "current") ? cols : null;
}

/** The boxes named in a line of column headings, left to right, with where each starts (PDF) or its order (text). */
function headingSections(line: PaystubLine): { section: PaystubSection; x: number | null }[] {
  if (line.cells?.length) {
    const out: { section: PaystubSection; x: number | null }[] = [];
    for (const c of line.cells) {
      const s = sectionWord(c.text);
      if (s) out.push({ section: s, x: c.x });
    }
    return out;
  }
  return line.text
    .split(/\b(?:this period|current|amount|period|year[- ]to[- ]date|ytd|rate|hours|units|qty)\b/i)
    .map((chunk) => sectionWord(chunk.trim()))
    .filter((s): s is PaystubSection => s !== null)
    .map((section) => ({ section, x: null }));
}

/**
 * Which box each part of a line is in. With positions, boxes are columns of the page: a heading sets
 * the box from its left edge, and a label belongs to the nearest box starting left of it. OCR text
 * has no positions: the parts of a line that fills every box are the boxes in order; a line with
 * fewer parts could be in any of them.
 */
class Boxes {
  private columns: { x: number; section: PaystubSection }[] = [];
  private slots: PaystubSection[] = [];

  reset(heads: { section: PaystubSection; x: number | null }[]) {
    if (!heads.length) return;
    if (heads[0].x !== null) for (const h of heads) this.setAt(h.x!, h.section);
    else this.slots = heads.map((h) => h.section);
  }

  private setAt(x: number, section: PaystubSection) {
    const near = this.columns.find((c) => Math.abs(c.x - x) <= 40);
    if (near) near.section = section;
    else this.columns.push({ x, section });
    this.columns.sort((a, b) => a.x - b.x);
  }

  /** A heading part of a line: `slot` is its place among the line's parts, `parts` how many there are. */
  heading(section: PaystubSection, x: number | null, slot: number, parts: number) {
    if (x !== null) return this.setAt(x, section);
    if (parts >= 2 || this.slots.length <= 1) {
      this.slots[slot] = section;
      return;
    }
    // A heading alone on an OCR line: it follows the box of its kind ("After Tax" the pre-tax box,
    // taxes the earnings box), when exactly one box fits.
    const family = (s: PaystubSection | undefined) => (s === "pretax" || s === "aftertax" || s === "deductions" ? "deductions" : s);
    let fits = this.slots.flatMap((s, i) => (family(s) === family(section) ? [i] : []));
    if (fits.length !== 1 && section === "tax") fits = this.slots.flatMap((s, i) => (s === "earnings" ? [i] : []));
    // Taxes and deductions stacked in one box beside the earnings: the deductions come under the taxes.
    if (!fits.length && family(section) === "deductions") fits = this.slots.flatMap((s, i) => (s === "tax" ? [i] : []));
    if (fits.length === 1) this.slots[fits[0]] = section;
  }

  /** The boxes a label part could be in (one when certain, none before any heading). */
  at(x: number | null, slot: number, parts: number): PaystubSection[] {
    if (x !== null) {
      let best: PaystubSection | null = null;
      for (const c of this.columns) if (c.x <= x + 15) best = c.section;
      return best ? [best] : [];
    }
    if (!this.slots.length) return [];
    if (parts >= 2 || this.slots.length === 1) {
      const s = this.slots[Math.min(slot, this.slots.length - 1)];
      return s ? [s] : [];
    }
    return [...new Set(this.slots.filter(Boolean))];
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* Earnings lines                                                                                   */
/* ------------------------------------------------------------------------------------------------ */

/** Lines of an earnings box that aren't pay for something. */
const NOT_EARNING_RE = /^\W*(?:total|gross|net)\b|taxable|balance|accru|available|year[- ]to[- ]date|\bytd\b/i;

/** "1,234.5000" as a plain decimal string ("1234.50"); null when it isn't a small positive number. */
function plainDecimal(text: string): string | null {
  const m = /^\$?(\d{1,3}(?:,\d{3})+|\d{0,6})\.(\d{1,6})$/.exec(text);
  if (!m) return null;
  const whole = m[1].replace(/,/g, "").replace(/^0+(?=\d)/, "") || "0";
  const part = m[2].replace(/0+$/, "").padEnd(2, "0");
  return /[1-9]/.test(whole + part) ? `${whole}.${part}` : null;
}

/** A decimal string in ten-thousandths, for multiplying hours by a rate exactly. */
function tenThousandths(s: string): number {
  const [w, f = ""] = s.split(".");
  return Number(w) * 10_000 + Number(f.slice(0, 4).padEnd(4, "0"));
}

/** Hours × rate is the amount, within a cent (rates are printed rounded, so half a percent for those). */
function multipliesTo(a: string, b: string, cents: Cents): boolean {
  const product = Math.round((tenThousandths(a) * tenThousandths(b)) / 1_000_000);
  return Math.abs(product - Math.abs(cents)) <= Math.max(1, Math.floor(Math.abs(cents) / 200));
}

const signedCents = (t: string): Cents | null => (MONEY_RE.test(t) ? parseCsvAmountToCents(t) : null);

/**
 * A part of the earnings box as an earnings line. With positions, the column headings say which
 * number is which. Without (OCR text), the last two are this period and the year to date (one alone
 * is the year to date), and two before them are hours and rate when they multiply to the amount;
 * `hoursFirst` is the headings' order.
 */
function earningOf(seg: Segment, columns: Column[] | null, hasYtd: boolean, hoursFirst: boolean, untaxed: boolean): PaystubEarning | null {
  const label = seg.label.replace(/^[\s*#]+|[\s:*]+$/g, "").replace(/\s+/g, " ").slice(0, 60);
  if (!/[a-z]{2}/i.test(label) || NOT_EARNING_RE.test(label) || !seg.nums.length) return null;
  let hours: string | null = null;
  let rate: string | null = null;
  let cents: Cents | null = null;
  let ytd: Cents | null = null;
  if (columns && seg.nums.every((n) => n.center !== null)) {
    for (const n of seg.nums) {
      const col = columns.reduce((best, c) => (Math.abs(c.center - n.center!) < Math.abs(best.center - n.center!) ? c : best));
      if (col.kind === "current") cents = signedCents(n.text);
      else if (col.kind === "ytd") ytd = signedCents(n.text);
      else if (col.kind === "rate") rate = plainDecimal(n.text);
      else hours = plainDecimal(n.text);
    }
  } else {
    const list = seg.nums.map((n) => n.text);
    const amounts = hasYtd && list.length >= 2 ? list.slice(-2) : list.slice(-1);
    if (hasYtd) ytd = signedCents(amounts[amounts.length - 1]);
    if (!hasYtd || amounts.length === 2) cents = signedCents(amounts[0]);
    const [a, b] = list.slice(0, -amounts.length).slice(-2).map(plainDecimal);
    if (a && b && cents !== null && multipliesTo(a, b, cents)) {
      // A rate often has three or four decimals; hours have two.
      const places = (t: string) => t.split(".")[1]?.length ?? 0;
      const [pa, pb] = list.slice(0, -amounts.length).slice(-2).map(places);
      const aIsHours = pa === pb ? hoursFirst : pa < pb;
      [hours, rate] = aIsHours ? [a, b] : [b, a];
    }
  }
  if (cents === null && ytd === null) return null;
  return { label, hours, rate, cents, ytd, untaxed };
}

/* ------------------------------------------------------------------------------------------------ */
/* Where the net pay went                                                                           */
/* ------------------------------------------------------------------------------------------------ */

/** "CHECKING  $1,000.00": the kind of account and what went there, no account number. */
const ACCOUNT_KIND_RE = /^(?:checking|savings)$/i;
/** The amount of the check or advice at the foot of a stub: "PAY … $ *****2,345.67". */
const CHECK_AMOUNT_RE = /\*{2,}\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?!\d)/;

/** The amount on the check or advice, when the stub has one filled in with asterisks. */
function checkAmount(lines: PaystubLine[]): Cents | null {
  for (const line of lines) {
    const m = CHECK_AMOUNT_RE.exec(line.text);
    if (m) return parseCsvAmountToCents(m[1]);
  }
  return null;
}

/** A masked account number: XXXXXX1234, ****1234, ...1234, xx-1234. */
const MASKED_RE = /^(?:[x*•#]{2,}|\.{2,})-?(\d{2,6})$/i;

/** "Checking  XXXXXXXX1234  XXXXX5678  1000.00": the first masked number is the account, the last amount what went there. */
function depositOf(line: PaystubLine): PaystubDepositLine | null {
  const tokens = line.text.split(/\s+/).map((t) => t.replace(/^[(:]+|[),:]+$/g, ""));
  const masked = tokens.map((t) => MASKED_RE.exec(t)).find((m) => m);
  if (!masked) return null;
  const amounts = tokens.filter((t) => MONEY_RE.test(t)).map((t) => parseCsvAmountToCents(t));
  const cents = amounts.length ? amounts[amounts.length - 1] : null;
  if (cents === null || cents === 0) return null;
  return { last4: masked[1].slice(-4), cents: Math.abs(cents) };
}

/* ------------------------------------------------------------------------------------------------ */
/* Dates                                                                                            */
/* ------------------------------------------------------------------------------------------------ */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE_RE = new RegExp(
  [
    "\\b(\\d{1,2})[/-](\\d{1,2})[/-](\\d{4}|\\d{2})\\b",
    "\\b(\\d{4})-(\\d{2})-(\\d{2})\\b",
    `\\b${MON}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`,
    `\\b(\\d{1,2})[- ]${MON}[- ,]+(\\d{4}|\\d{2})\\b`,
  ].join("|"),
  "gi",
);

const pad = (n: number) => String(n).padStart(2, "0");
const fullYear = (y: string) => (y.length === 4 ? Number(y) : Number(y) + (Number(y) < 70 ? 2000 : 1900));

function validIso(y: number, m: number, d: number): ISODate | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? (`${y}-${pad(m)}-${pad(d)}` as ISODate) : null;
}

/** Dates in a line of text, with where they start. */
export function datesIn(text: string): { at: number; iso: ISODate }[] {
  const out: { at: number; iso: ISODate }[] = [];
  DATE_RE.lastIndex = 0;
  let r: RegExpExecArray | null;
  while ((r = DATE_RE.exec(text))) {
    let iso: ISODate | null = null;
    if (r[1]) iso = validIso(fullYear(r[3]), Number(r[1]), Number(r[2]));
    else if (r[4]) iso = validIso(Number(r[4]), Number(r[5]), Number(r[6]));
    else if (r[7]) iso = validIso(Number(r[9]), MONTHS.indexOf(r[7].slice(0, 3).toLowerCase()) + 1, Number(r[8]));
    else if (r[10]) iso = validIso(fullYear(r[12]), MONTHS.indexOf(r[11].slice(0, 3).toLowerCase()) + 1, Number(r[10]));
    if (iso) out.push({ at: r.index, iso });
  }
  return out;
}

type DateKind = "pay" | "start" | "end" | "range";
const DATE_LABELS: { kind: DateKind; re: RegExp }[] = [
  // "Period Beg/End: 01/01/2030 - 01/14/2030"
  { kind: "range", re: /\b(?:pay )?period\s*(?:beg(?:in(?:ning)?)?\.?|start(?:ing)?|from)\s*\/\s*(?:end(?:ing)?|to)\b/gi },
  { kind: "start", re: /\b(?:pay )?period\s*(?:begin(?:ning)?|beg\.?|start(?:ing)?|from)\b|\b(?:begin(?:ning)?|start) date\b/gi },
  { kind: "end", re: /\b(?:pay )?period\s*(?:end(?:ing)?|to|thru|through)\b|\bend(?:ing)? date\b/gi },
  { kind: "pay", re: /\b(?:pay|check|cheque|advice|payment|deposit|payroll)\s*(?:date|dt)\b|\bpay ?day\b|\bdate paid\b/gi },
  { kind: "range", re: /\b(?:pay )?period\b/gi },
];

/** "Date:" with no word before it (in its own cell, or after a number in OCR text). */
const LONE_DATE_RE = /(?:^|[^a-z\s:])\s*\bdate\s*:\s*(?=\d)/i;

function dateLabels(text: string): { at: number; end: number; kind: DateKind }[] {
  const found: { at: number; end: number; kind: DateKind }[] = [];
  for (const { kind, re } of DATE_LABELS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const at = m.index;
      const end = at + m[0].length;
      if (found.some((f) => at < f.end && end > f.at)) continue; // a more specific label already covers it
      found.push({ at, end, kind });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

function findDates(lines: PaystubLine[]): { payDate: ISODate | null; periodStart: ISODate | null; periodEnd: ISODate | null } {
  const got: Partial<Record<"pay" | "start" | "end", ISODate>> = {};
  const set = (k: "pay" | "start" | "end", v: ISODate | undefined) => {
    if (v && !got[k]) got[k] = v;
  };
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    const labels = dateLabels(text);
    if (!labels.length) continue;
    const dates = datesIn(text);
    if (dates.length) {
      labels.forEach((lb, k) => {
        const until = labels[k + 1]?.at ?? Number.POSITIVE_INFINITY;
        const mine = dates.filter((d) => d.at >= lb.end && d.at < until);
        if (lb.kind === "range") {
          if (mine.length >= 2) {
            set("start", mine[0].iso);
            set("end", mine[1].iso);
          }
        } else set(lb.kind, mine[0]?.iso);
      });
      continue;
    }
    // Headings on this line, values on the next ("Pay Date  Period Beginning  Period Ending").
    const next = lines[i + 1] ? datesIn(lines[i + 1].text) : [];
    if (!next.length || dateLabels(lines[i + 1].text).length) continue;
    let j = 0;
    for (const lb of labels) {
      if (lb.kind === "range") {
        set("start", next[j]?.iso);
        set("end", next[j + 1]?.iso);
        j += 2;
      } else set(lb.kind, next[j++]?.iso);
    }
  }
  // The check at the foot of a stub has only "Date: 1/15/30" (a "Hire Date:" or "Print Date:" isn't it).
  for (let i = 0; i < lines.length && !got.pay; i++) {
    const texts = lines[i].cells?.length ? lines[i].cells!.map((c) => c.text) : [lines[i].text];
    for (const t of texts) {
      const m = LONE_DATE_RE.exec(t);
      if (m) set("pay", datesIn(t.slice(m.index + m[0].length)).find((d) => d.at === 0)?.iso);
    }
  }
  // A period nowhere near the pay date is a misprint (a wrong year): better none than a wrong one.
  if (got.pay && got.end) {
    const days = diffDays(got.pay, got.end);
    if (days > 62 || days < -31) got.start = got.end = undefined;
  }
  return { payDate: got.pay ?? null, periodStart: got.start ?? null, periodEnd: got.end ?? null };
}

/* ------------------------------------------------------------------------------------------------ */
/* Employer                                                                                         */
/* ------------------------------------------------------------------------------------------------ */

const SUFFIX_RE = /^(inc|llc|l\.l\.c|corp|corporation|company|co|ltd|lp|llp|pllc|plc|group|holdings|partners|associates|enterprises)\.?$/i;
const STREET_RE = /^(?:\d{1,6}[a-z]?\s+[a-z0-9]|p\.?\s*o\.?\s*box\b)/i;
const NOT_A_NAME_RE =
  /statement|earnings|\bpay\b|advice|period|page|employee|deposit|check|voucher|summary|total|date|number|\bid\b|batch|ssn|social|account|inquir|phone|call|hours|basis|rate|company code|\bdept\b|location/i;
/** Where the text of an OCR line stops being a name ("ACME HEALTH  Period Beg/End: …"). */
const NAME_STOP_RE = /\s(?:period|advice|pay date|check date|employee|page \d|batch|statement)\b.*$/i;

function cleanName(s: string): string | null {
  const t = s
    .replace(/^[\s:,-]+|[\s:,-]+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 120);
  return t && /[a-z]/i.test(t) ? t : null;
}

const nameLike = (s: string) =>
  s.length >= 3 &&
  s.length <= 60 &&
  /^[A-Za-z][A-Za-z0-9&.,'’\- ]*$/.test(s) &&
  (s.match(/[A-Za-z]/g)?.length ?? 0) >= 3 &&
  !NOT_A_NAME_RE.test(s) &&
  !STREET_RE.test(s);

/** A line's parts: cells close together (PDF), or text between wide gaps (OCR). */
function partsOf(line: PaystubLine): { text: string; x: number | null }[] {
  if (!line.cells?.length) return line.text.split(/\s{2,}/).map((t) => ({ text: t.trim(), x: null }));
  const out: { text: string; x: number | null; x2: number }[] = [];
  for (const c of line.cells) {
    const last = out[out.length - 1];
    if (last && c.x - last.x2 <= BOX_GAP) {
      last.text += ` ${c.text}`;
      last.x2 = c.x2;
    } else out.push({ text: c.text, x: c.x, x2: c.x2 });
  }
  return out.map((p) => ({ text: p.text.trim(), x: p.x }));
}

function findEmployer(lines: PaystubLine[]): string | null {
  for (const line of lines) {
    const m = /\b(?:company|employer)(?: name)?\s*:\s*(.+)$/i.exec(line.text);
    if (m) {
      const name = cleanName(m[1].split(/\s{2,}/)[0]);
      if (name) return name;
    }
  }
  // "BLUE HERON WIDGETS  No. 00012345": the heading of a check or advice, with its number.
  for (const line of lines.slice(0, 4)) {
    const m = /^(.+?)\s+(?:check |advice )?no\.?\s*\d{5,}\s*$/i.exec(line.text);
    const name = m && nameLike(m[1].trim()) ? cleanName(m[1]) : null;
    if (name) return name;
  }
  // "Acme Widgets, Inc.": a name ending in a company word.
  for (const line of lines.slice(0, 12)) {
    if (/\d\.\d{2}\b/.test(line.text)) continue; // an earnings line ("BONUS INC  5000.00"), not a name
    for (const p of partsOf(line)) {
      const words = p.text.split(/[\s,]+/).filter(Boolean);
      if (words.length < 2 || !words.slice(1).some((w) => SUFFIX_RE.test(w))) continue;
      if (/\d+\.\d{2}|\b\d{5}(-\d{4})?\b/.test(p.text) || /pay|statement|earnings|deposit/i.test(p.text)) continue;
      const name = cleanName(p.text);
      if (name) return name;
    }
  }
  // The first name above a street address ("NORTHFIELD TOOLS-RIVERBEND / 900 RIVER RD"); the employer's comes first.
  const top = lines.slice(0, 30);
  for (let i = 0; i < top.length; i++) {
    for (const p of partsOf(top[i])) {
      const text = p.text.replace(NAME_STOP_RE, "").trim();
      if (!nameLike(text)) continue;
      for (const next of top.slice(i + 1, i + 4)) {
        const parts = partsOf(next);
        const street = parts.some((q) => STREET_RE.test(q.text) && (p.x === null || q.x === null || Math.abs(q.x - p.x) <= 25));
        if (street) return cleanName(text);
        if (parts.some((q) => (p.x === null || q.x === null || Math.abs(q.x - p.x) <= 25) && nameLike(q.text.replace(NAME_STOP_RE, "").trim()))) break;
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------------------------------------ */
/* A stub                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

const isCurrentLabel = (s: string) => /^(current|this period|period)$/i.test(s.trim());
const isYtdLabel = (s: string) => /^(ytd|year[- ]to[- ]date)$/i.test(s.trim());

/** A summary table: a row of headings, then a "Current" and/or "YTD" row with one amount per heading. */
function summaryTable(lines: PaystubLine[], i: number): { field: PaystubField | null; current?: Cents; ytd?: Cents }[] | null {
  const heads = lines[i].text.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
  if (heads.length < 3 || /\d+\.\d{2}/.test(lines[i].text)) return null;
  const fields = heads.map((h) => classifyPaystubLabel(h));
  if (!fields.includes("gross") || !fields.includes("net")) return null;
  const cols = heads.map((_, k) => ({ field: fields[k] }) as { field: PaystubField | null; current?: Cents; ytd?: Cents });
  let used = false;
  for (const next of lines.slice(i + 1, i + 4)) {
    const [first, ...rest] = segmentsOf(tokensOf(next));
    if (!first) continue;
    const kind = isCurrentLabel(first.label) ? "current" : isYtdLabel(first.label) ? "ytd" : null;
    if (!kind || rest.length || first.money.length !== heads.length) continue;
    first.money.forEach((m, k) => (cols[k][kind] = m.cents));
    used = true;
  }
  return used ? cols : null;
}

/** One amount (or pair) read from a line, before the stub's figures are added up. */
interface Reading {
  field: PaystubField;
  label: string;
  current: Cents | null;
  ytd: Cents | null;
  /** A lone amount whose column wasn't certain (no positions): this period or year to date. */
  lone: boolean;
}

/** The readings added up: one gross and one net (the first wins), the rest summed; a box printed twice counts once. */
function sumReadings(readings: readonly Reading[], figures: PaystubFigures, locked: ReadonlySet<PaystubField>): PaystubFigures {
  const out = emptyFigures();
  for (const f of locked) out[f] = { ...figures[f] };
  const seen = new Set<string>();
  for (const r of readings) {
    if (locked.has(r.field) || (r.current === null && r.ytd === null)) continue;
    const key = `${r.field}|${r.label.toLowerCase()}|${r.current}|${r.ytd}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const f = out[r.field];
    if (r.field === "gross" || r.field === "net") {
      if (f.current === null) f.current = r.current;
      if (f.ytd === null) f.ytd = r.ytd;
      continue;
    }
    if (r.current !== null) f.current = (f.current ?? 0) + r.current;
    if (r.ytd !== null) f.ytd = (f.ytd ?? 0) + r.ytd;
  }
  return out;
}

const flip = (r: Reading): Reading => ({ ...r, current: r.ytd, ytd: r.current });

/**
 * Lone amounts in a stub that prints a year to date are taken as the year to date (a line with pay
 * this period prints both: "ABC - 401(k)  24500.00" is a 401(k) already at its limit), gross and net
 * as this period. Then, if the stub doesn't add up and taking one of them (or all) the other way
 * makes it add up exactly, that wins. An amount larger than the gross pay is never this period's.
 */
function settleLoneAmounts(readings: Reading[], figures: PaystubFigures, locked: ReadonlySet<PaystubField>): PaystubFigures {
  let sum = sumReadings(readings, figures, locked);
  const gross = sum.gross.current;
  const flippable = readings
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.lone && r.field !== "gross" && r.field !== "net" && DEDUCTION_FIELDS.includes(r.field) && (gross === null || (r.ytd ?? 0) <= gross));
  const rest = unaccountedCents(sum);
  if (rest === null || rest === 0 || !flippable.length) return sum;
  const tryWith = (idx: Set<number>) => {
    const next = readings.map((r, i) => (idx.has(i) ? flip(r) : r));
    const s = sumReadings(next, figures, locked);
    return unaccountedCents(s) === 0 ? s : null;
  };
  for (const { i } of flippable) {
    const s = tryWith(new Set([i]));
    if (s) return s;
  }
  const all = tryWith(new Set(flippable.map((f) => f.i)));
  if (all) sum = all;
  return sum;
}

export function parsePaystub(lines: PaystubLine[]): ParsedPaystub {
  const all = lines.map((l) => l.text).join("\n");
  const hasYtd = /\bytd\b|year[- ]to[- ]date/i.test(all);
  const starredUntaxed = /\*\s*(?:excluded from (?:federal )?taxable|non-?taxable|not taxable|excluded from (?:federal )?wages)/i.test(all);
  const tableFigures = emptyFigures();
  const fromTable = new Set<PaystubField>();
  const readings: Reading[] = [];
  /** Lines of a deductions box whose label isn't known ("SAMPLE FUND  25.00"). */
  const unknown: Reading[] = [];
  const deposits: PaystubDepositLine[] = [];
  /** Deposits without an account number, under the net pay ("CHECKING  $1,000.00"). */
  const plainDeposits: PaystubDepositLine[] = [];
  /** The earnings box's lines: certainly its own, and those that may be (an OCR line with one box of two). */
  const earningLines: { line: PaystubEarning; sure: boolean }[] = [];
  let hoursFirst = false;
  let netSeen = false;
  const boxes = new Boxes();
  let columns: Column[] | null = null;

  for (let i = 0; i < lines.length; i++) {
    const table = summaryTable(lines, i);
    if (table) {
      for (const c of table) {
        if (c.field === "gross" || c.field === "net") {
          tableFigures[c.field] = { current: c.current ?? null, ytd: c.ytd ?? null };
          fromTable.add(c.field);
        }
      }
      continue;
    }
    if (isHeadingText(lines[i].text)) {
      const heading = headingColumns(lines[i]);
      if (heading) columns = heading;
      const hoursAt = lines[i].text.search(/\b(?:hours|units|qty)\b/i);
      const rateAt = lines[i].text.search(/\brate\b/i);
      if (hoursAt >= 0 && rateAt >= 0) hoursFirst = hoursAt < rateAt;
      boxes.reset(headingSections(lines[i]));
      continue;
    }
    const run = lines[i].cells?.length ? null : headingRun(lines[i].text);
    if (run) {
      boxes.reset(run.map((section) => ({ section, x: null })));
      continue;
    }
    const deposit = depositOf(lines[i]);
    if (deposit) {
      if (!deposits.some((d) => d.last4 === deposit.last4 && d.cents === deposit.cents)) deposits.push(deposit);
      continue;
    }
    const segments = segmentsOf(tokensOf(lines[i]));
    const parts = segments.length;
    segments.forEach((seg, slot) => {
      if (!seg.money.length) {
        const section = sectionOf(seg.label);
        if (section) boxes.heading(section, seg.x, slot, parts);
        return;
      }
      if (netSeen && seg.money.length === 1 && ACCOUNT_KIND_RE.test(seg.label)) {
        if (seg.money[0].cents > 0) plainDeposits.push({ last4: null, cents: seg.money[0].cents });
        return;
      }
      const starred = starredUntaxed && /^\s*\*/.test(seg.label);
      const sections = boxes.at(seg.x, slot, parts);
      let field = classifyIn(seg.label, sections, starred);
      if (sections.includes("earnings") && field !== "gross" && field !== "net") {
        const as = classifyPaystubLabel(seg.label, { section: "earnings", starredUntaxed: starred });
        const line = as === "gross" || as === "net" ? null : earningOf(seg, columns, hasYtd, hoursFirst, starred || as === "untaxed");
        if (line) earningLines.push({ line, sure: sections.length === 1 });
      }
      const known = field !== null;
      if (!field && /[a-z]/i.test(seg.label) && !/^\W*total\b|balance|taxable/i.test(seg.label)) {
        const box = sections.filter((s) => s !== "earnings");
        if (box.length === 1 && box[0] === "pretax") field = "benefits";
        else if (box.length === 1 && (box[0] === "aftertax" || box[0] === "deductions")) field = "afterTax";
      }
      if (field === "net") netSeen = true;
      if (!field || fromTable.has(field)) return;
      const ytdLabel = /\bytd\b|year[- ]to[- ]date/i.test(seg.label);
      let current: Cents | null = null;
      let ytd: Cents | null = null;
      let lone = false;
      if (ytdLabel) ytd = seg.money[seg.money.length - 1].cents;
      else if (columns && seg.money.every((m) => m.center !== null)) {
        for (const m of seg.money) {
          const col = columns.reduce((best, c) => (Math.abs(c.center - m.center!) < Math.abs(best.center - m.center!) ? c : best));
          if (col.kind === "current") current = m.cents;
          else if (col.kind === "ytd") ytd = m.cents;
        }
      } else if (hasYtd && seg.money.length >= 2) {
        current = seg.money[seg.money.length - 2].cents;
        ytd = seg.money[seg.money.length - 1].cents;
      } else if (hasYtd && field !== "gross" && field !== "net") {
        ytd = seg.money[0].cents;
        lone = true;
      } else {
        current = seg.money[seg.money.length - 1].cents;
        lone = hasYtd;
      }
      (known ? readings : unknown).push({ field, label: seg.label, current, ytd, lone });
    });
  }

  // Net pay printed as $0.00 with deposits below it: nothing was left to pay by check.
  const depositSum = (list: readonly PaystubDepositLine[]) => list.reduce((sum, d) => sum + d.cents, 0);
  const paid = depositSum(deposits) || depositSum(plainDeposits) || checkAmount(lines) || 0;
  if (paid > 0) {
    if (tableFigures.net.current === 0) tableFigures.net.current = paid;
    for (const r of readings) if (r.field === "net" && r.current === 0) r.current = paid;
  }
  // A lone gross larger than a year of net pay is the year's ("Gross Pay  90000.00  …  Net Pay  50.00  70000.00").
  const netYtd = readings.find((r) => r.field === "net" && r.ytd !== null)?.ytd ?? null;
  for (const r of readings) {
    if (r.field === "gross" && r.lone && netYtd !== null && r.current !== null && r.current > netYtd) [r.current, r.ytd] = [null, r.current];
  }
  let figures = settleLoneAmounts(readings, tableFigures, fromTable);
  // A check for a reimbursement alone leaves its gross pay blank.
  if (figures.gross.current === null && figures.gross.ytd !== null && figures.net.current !== null && figures.net.current === figures.untaxed.current) {
    figures.gross.current = 0;
  }
  // Deductions with a name this reader doesn't know count when the stub adds up only with them.
  const rest = unaccountedCents(figures);
  if (unknown.length && rest !== null && rest !== 0) {
    const withUnknown = settleLoneAmounts([...readings, ...unknown], tableFigures, fromTable);
    if (unaccountedCents(withUnknown) === 0) figures = withUnknown;
  }
  // Deposits without account numbers are only kept when they are the net pay, split.
  if (!deposits.length && plainDeposits.length > 1 && depositSum(plainDeposits) === figures.net.current) deposits.push(...plainDeposits);
  const found = PAYSTUB_FIELDS.filter((f) => figures[f].current !== null || figures[f].ytd !== null).length;
  // Earnings lines that don't come to the gross pay were misread, or aren't all there: none is better.
  const earnings =
    [earningLines.filter((e) => e.sure), earningLines].map((list) => list.map((e) => e.line)).find((list) => earningsAddUp(list, figures)) ?? [];
  return { employer: findEmployer(lines), ...findDates(lines), figures, deposits, earnings, hasYtd, found };
}
