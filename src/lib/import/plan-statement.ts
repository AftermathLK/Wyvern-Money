import { z } from "zod";
import { addDays, isISODate, type ISODate } from "@/lib/dates";
import { decimalToScaled, parseMoneyToCents, sumCents, toDecimal6, type Cents } from "@/lib/money";
import type { PdfCell, PdfLine } from "./statement";

/**
 * Retirement plan statements (401(k), 403(b)) as PDFs (plain module: browser + tests). The layout read is a quarterly
 * "Retirement Account Statement": a summary (beginning and ending balance, your and your
 * employer's contributions, credits and fees, gain or loss), a Recent Activity table with each fund's figures, ticker and
 * units at the end, and Transaction Details listing every contribution, fee, credit, dividend and capital gain by day,
 * price and units. Nothing is guessed: whatever doesn't add up is listed in `problems`, and `finance/plan-history.ts`
 * turns the statements into the account's history.
 */

export type PlanActivityKind = "contribution" | "fee" | "credit" | "dividend" | "capital_gain" | "transfer" | "withdrawal" | "other";

export interface PlanFund {
  name: string;
  /** As printed; a plan's own fund (a collective trust, an unlisted share class) has none. */
  ticker: string | null;
  beginningCents: Cents;
  moneyInCents: Cents;
  /** Printed as a positive amount: money that left. */
  moneyOutCents: Cents;
  /** Exchanges between funds: negative out of this fund, positive into it. Not itemized by day. */
  transfersCents: Cents;
  /** Credits and fees, net: positive = credits beat fees. */
  feesCents: Cents;
  gainCents: Cents;
  endingCents: Cents;
  /** Units held at the end of the period (6 decimals). */
  units: string;
}

export interface PlanActivity {
  date: ISODate;
  /** The fund's name as this statement prints it (its Recent Activity row has the same one). */
  fund: string;
  kind: PlanActivityKind;
  /** The statement's own words ("Money In", "Plan Service Credit", "Periodic Dividends"). */
  label: string;
  /** Price per unit that day (6 decimals). */
  price: string;
  /** Units added (negative: taken out), 6 decimals. */
  units: string;
  /** Money into the account positive, out of it negative. */
  amountCents: Cents;
}

export interface PlanStatement {
  /** First and last day of the period. */
  from: ISODate;
  to: ISODate;
  /** The plan account number as printed ("AB123456 00001"), to tell plans apart. */
  account: string | null;
  /** "401(k) Plan", "403(b) Plan". */
  plan: string | null;
  beginningCents: Cents;
  endingCents: Cents;
  yoursCents: Cents;
  employerCents: Cents;
  moneyOutCents: Cents;
  feesCents: Cents;
  gainCents: Cents;
  funds: PlanFund[];
  activity: PlanActivity[];
  /** Checks that failed, as sentences. An empty list = every figure adds up. */
  problems: string[];
}

export class PlanStatementError extends Error {}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONEY = /^-?\$-?[\d,]+\.\d{2}$/;
const DECIMAL6 = /^-?[\d,]*\d\.\d{6}$/;
const SLASH_DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const TICKER = /^[A-Z][A-Z0-9]{2,5}$/;
const PERIOD = /\b([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s*[-–]\s*([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\b/;
const ACCOUNT_HEADER = /^([A-Z]{1,4}\d{4,10}\s+\d{3,6})\s+-\s+(.+?)\s+-\s+.+$/;

/** A PDF looks like one of these statements: its title and its two tables. */
export function isPlanStatement(lines: readonly PdfLine[]): boolean {
  const text = lines.slice(0, 400).map((l) => l.text).join("\n");
  return /Retirement Account Statement/i.test(text) && /Recent Activity/.test(text) && /Units\/Shares/.test(text);
}

const money = (text: string): Cents | null => (MONEY.test(text) ? parseMoneyToCents(text.replace("$-", "-$")) : null);
const units6 = (text: string): string => toDecimal6(text.replace(/,/g, ""));
const norm = (s: string) => s.replace(/[—–]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

function longDate(month: string, day: string, year: string): ISODate | null {
  const m = MONTHS.indexOf(month.toLowerCase());
  if (m < 0) return null;
  const iso = `${year}-${String(m + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isISODate(iso) ? iso : null;
}

function slashDate(text: string): ISODate | null {
  const m = SLASH_DATE.exec(text);
  if (!m) return null;
  const iso = `${m[3]}-${m[1]}-${m[2]}`;
  return isISODate(iso) ? iso : null;
}

/** The first money cell after a cell reading `label` on the first line that has one. */
function summaryFigure(lines: readonly PdfLine[], label: string): Cents | null {
  const want = norm(label);
  for (const l of lines) {
    const i = l.cells.findIndex((c) => norm(c.text) === want);
    if (i < 0) continue;
    for (const c of l.cells.slice(i + 1)) {
      const v = money(c.text);
      if (v !== null) return v;
    }
  }
  return null;
}

function kindOf(section: string, label: string): PlanActivityKind {
  const s = norm(section);
  const l = norm(label);
  if (/dividend/.test(s) || /dividend/.test(l)) return "dividend";
  if (/capital gain/.test(s) || /capital gain/.test(l)) return "capital_gain";
  if (/credit/.test(l)) return "credit";
  if (/\bfees?\b|expense/.test(l)) return "fee";
  if (/money in|contribution|deferral|match/.test(l) || /contribution/.test(s)) return "contribution";
  if (/transfer|exchange|rebalanc/.test(l) || /transfer|exchange/.test(s)) return "transfer";
  if (/withdraw|distribution|loan|rollover out/.test(l) || /withdraw|distribution/.test(s)) return "withdrawal";
  if (/fee/.test(s)) return "fee";
  return "other";
}

/** A Recent Activity row: name, maybe a ticker, seven amounts, the units and the share of the account. */
function fundRow(cells: readonly PdfCell[]): PlanFund | "totals" | null {
  const first = cells.findIndex((c) => money(c.text) !== null);
  if (first < 1) return null;
  const amounts = cells.slice(first, first + 7).map((c) => money(c.text));
  if (amounts.length < 7 || amounts.some((v) => v === null)) return null;
  const rest = cells.slice(first + 7).map((c) => c.text);
  const nameCells = cells.slice(0, first).map((c) => c.text);
  if (nameCells.length === 1 && /^totals?$/i.test(nameCells[0])) return "totals";
  if (!rest.length || !DECIMAL6.test(rest[0])) return null;
  let ticker: string | null = null;
  if (nameCells.length > 1 && TICKER.test(nameCells.at(-1)!)) ticker = nameCells.pop()!;
  const [beginning, moneyIn, moneyOut, transfers, fees, gain, ending] = amounts as Cents[];
  return {
    name: nameCells.join(" ").replace(/\s+/g, " ").trim(),
    ticker,
    beginningCents: beginning,
    moneyInCents: moneyIn,
    moneyOutCents: Math.abs(moneyOut),
    transfersCents: transfers,
    feesCents: fees,
    gainCents: gain,
    endingCents: ending,
    units: units6(rest[0]),
  };
}

/** A Transaction Details row: day, fund, kind, price, units, amount. */
function activityRow(cells: readonly PdfCell[], section: string): PlanActivity | null {
  const date = slashDate(cells[0]?.text ?? "");
  if (!date || cells.length < 5) return null;
  const tail = cells.slice(-3).map((c) => c.text);
  const amount = money(tail[2]);
  if (!DECIMAL6.test(tail[0]) || !DECIMAL6.test(tail[1]) || amount === null) return null;
  const middle = cells.slice(1, -3).map((c) => c.text);
  if (!middle.length) return null;
  const label = middle.length > 1 ? middle.pop()! : "";
  return {
    date,
    fund: middle.join(" ").replace(/\s+/g, " ").trim(),
    kind: kindOf(section, label || section),
    label: label || section,
    price: units6(tail[0]),
    units: units6(tail[1]),
    amountCents: amount,
  };
}

/** A dividend or capital gain row: fund, then the declared day's four figures, then the credited day's (which count). */
function distributionRow(cells: readonly PdfCell[], section: string): PlanActivity | null {
  const dates = cells.map((c, i) => (slashDate(c.text) ? i : -1)).filter((i) => i >= 0);
  if (dates.length < 2) return null;
  const at = dates.at(-1)!;
  const credited = cells.slice(at, at + 4).map((c) => c.text);
  if (credited.length < 4) return null;
  const [day, units, price, amount] = credited;
  const cents = money(amount);
  if (!DECIMAL6.test(units) || !DECIMAL6.test(price) || cents === null) return null;
  const fund = cells.slice(0, dates[0]).map((c) => c.text).join(" ").replace(/\s+/g, " ").trim();
  if (!fund) return null;
  return {
    date: slashDate(day)!,
    fund,
    kind: kindOf(section, section),
    label: section,
    price: units6(price),
    units: units6(units),
    amountCents: cents,
  };
}

const sumUnits = (list: readonly string[]): bigint => list.reduce((s, u) => s + decimalToScaled(u, 6), 0n);

/** Checks: the summary adds up, the funds add up to it, each fund adds up, the itemized rows add up to the summary. */
export function planStatementProblems(s: Omit<PlanStatement, "problems">): string[] {
  const out: string[] = [];
  const dollars = (c: Cents) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const summary = s.beginningCents + s.yoursCents + s.employerCents - s.moneyOutCents + s.feesCents + s.gainCents;
  if (summary !== s.endingCents) out.push(`The summary doesn't add up to its ending balance (off by ${dollars(s.endingCents - summary)}).`);
  if (!s.funds.length) out.push("No funds were found in Recent Activity.");
  else {
    const ending = sumCents(s.funds.map((f) => f.endingCents));
    if (ending !== s.endingCents) out.push(`The funds' ending balances add up to ${dollars(ending)}, not the ${dollars(s.endingCents)} the summary shows.`);
    const beginning = sumCents(s.funds.map((f) => f.beginningCents));
    if (beginning !== s.beginningCents) out.push(`The funds' beginning balances add up to ${dollars(beginning)}, not ${dollars(s.beginningCents)}.`);
    const transfers = sumCents(s.funds.map((f) => f.transfersCents));
    if (transfers !== 0) out.push(`Exchanges between funds don't net to zero (${dollars(transfers)}).`);
    for (const f of s.funds) {
      const v = f.beginningCents + f.moneyInCents - f.moneyOutCents + f.transfersCents + f.feesCents + f.gainCents;
      if (v !== f.endingCents) out.push(`${f.name} doesn't add up (off by ${dollars(f.endingCents - v)}).`);
    }
  }
  const names = new Set(s.funds.map((f) => f.name));
  const unknown = [...new Set(s.activity.filter((a) => !names.has(a.fund)).map((a) => a.fund))];
  if (unknown.length) out.push(`Activity for a fund not in Recent Activity: ${unknown.join(", ")}.`);
  const contributions = sumCents(s.activity.filter((a) => a.kind === "contribution").map((a) => a.amountCents));
  if (contributions !== s.yoursCents + s.employerCents) {
    out.push(`The contributions listed add up to ${dollars(contributions)}, not the ${dollars(s.yoursCents + s.employerCents)} in the summary.`);
  }
  const fees = sumCents(s.activity.filter((a) => a.kind === "fee" || a.kind === "credit").map((a) => a.amountCents));
  if (fees !== s.feesCents) out.push(`The fees and credits listed add up to ${dollars(fees)}, not the ${dollars(s.feesCents)} in the summary.`);
  for (const a of s.activity) {
    if (a.date < s.from || a.date > addDays(s.to, 7)) out.push(`A row dated ${a.date} is outside the statement's period.`);
  }
  if (!sumUnits(s.funds.map((f) => f.units)) && s.endingCents > 0) out.push("No fund shows any units.");
  return out;
}

/**
 * Read one statement. Throws `PlanStatementError` with a sentence when it isn't one this reader knows, or holds more
 * than one plan (each plan's activity would need its own account).
 */
export function parsePlanStatement(lines: readonly PdfLine[]): PlanStatement {
  if (!isPlanStatement(lines)) throw new PlanStatementError("isn't a retirement plan statement this app can read.");
  let from: ISODate | null = null;
  let to: ISODate | null = null;
  for (const l of lines) {
    const m = PERIOD.exec(l.text);
    if (!m) continue;
    from = longDate(m[1], m[2], m[3]);
    to = longDate(m[4], m[5], m[6]);
    if (from && to) break;
  }
  if (!from || !to || from > to) throw new PlanStatementError("doesn't show the period it covers.");

  let account: string | null = null;
  let plan: string | null = null;
  for (const l of lines) {
    const m = ACCOUNT_HEADER.exec(l.text.replace(/\s+/g, " ").trim());
    if (m) {
      account = m[1].replace(/\s+/g, " ");
      plan = m[2];
      break;
    }
  }
  const plansListed = lines
    .filter((l) => l.page === 1)
    .filter((l) => /^[A-Z]{1,4}\d{4,10}$/.test(l.cells[0]?.text.split(/\s+/)[0] ?? "") && l.cells.some((c) => money(c.text) !== null)).length;
  if (plansListed > 1) throw new PlanStatementError("holds more than one plan: this app reads statements of one plan.");

  const figure = (label: string) => summaryFigure(lines, label);
  const beginningCents = figure("Beginning Balance—All Accounts") ?? figure("Beginning Balance");
  const endingCents = figure("Ending Balance—All Accounts") ?? figure("Ending Balance");
  const yoursCents = figure("Your Contributions") ?? 0;
  const employerCents = figure("Employer Contributions") ?? 0;
  const moneyOutCents = Math.abs(figure("Money Out") ?? 0);
  const feesCents = figure("Credits/Fees") ?? 0;
  const gainCents = figure("Gain/Loss") ?? 0;
  if (beginningCents === null || endingCents === null) throw new PlanStatementError("doesn't show its beginning and ending balances.");

  const funds: PlanFund[] = [];
  const activity: PlanActivity[] = [];
  let region: "none" | "funds" | "details" | "distributions" = "none";
  let section = "";
  for (const l of lines) {
    const first = l.cells[0]?.text ?? "";
    if (/^Recent Activity/.test(first)) {
      region = "funds";
      continue;
    }
    if (/^Transaction Details/.test(first)) {
      region = "details";
      continue;
    }
    if (/^(Fee\/Credit Details|Interest Rates|DOL Required|About Probability)/.test(first)) {
      region = "none";
      continue;
    }
    if (region === "details" && l.cells.some((c) => /^Date Credited$/.test(c.text))) {
      region = "distributions";
      continue;
    }
    if (region === "funds") {
      const row = fundRow(l.cells);
      if (row && row !== "totals" && !funds.some((f) => f.name === row.name)) funds.push(row);
      continue;
    }
    if (region === "details" || region === "distributions") {
      // A section heading ("Contributions", "Fees And Expenses", "Periodic Dividends"): one cell of words, not a
      // table header's first line, a total or a page number.
      if (l.cells.length === 1 && /^[A-Za-z][A-Za-z &/-]+$/.test(first) && !/^(total|transaction)$/i.test(first)) {
        section = first;
        continue;
      }
      const row = region === "details" ? activityRow(l.cells, section) : distributionRow(l.cells, section);
      if (row) activity.push(row);
    }
  }

  const base = { from, to, account, plan, beginningCents, endingCents, yoursCents, employerCents, moneyOutCents, feesCents, gainCents, funds, activity };
  return { ...base, problems: planStatementProblems(base) };
}

/* Checking what a browser sends ----------------------------------------------------------------- */

const isoDay = z.string().refine((d) => isISODate(d), "Not a date.");
const cents = z.number().int().min(-1e13).max(1e13);
const decimal6 = z.string().regex(/^-?\d{1,12}\.\d{6}$/);
const text = (max: number) => z.string().trim().min(1).max(max);
const KINDS = ["contribution", "fee", "credit", "dividend", "capital_gain", "transfer", "withdrawal", "other"] as const;

/** A parsed statement as the browser sends it; its `problems` are worked out again on the server. */
export const planStatementSchema = z.object({
  from: isoDay,
  to: isoDay,
  account: z.string().trim().max(60).nullable(),
  plan: z.string().trim().max(120).nullable(),
  beginningCents: cents,
  endingCents: cents,
  yoursCents: cents,
  employerCents: cents,
  moneyOutCents: cents,
  feesCents: cents,
  gainCents: cents,
  funds: z
    .array(
      z.object({
        name: text(160),
        ticker: z.string().regex(/^[A-Z][A-Z0-9]{2,5}$/).nullable(),
        beginningCents: cents,
        moneyInCents: cents,
        moneyOutCents: cents,
        transfersCents: cents,
        feesCents: cents,
        gainCents: cents,
        endingCents: cents,
        units: decimal6,
      }),
    )
    .max(60),
  activity: z
    .array(
      z.object({
        date: isoDay,
        fund: text(160),
        kind: z.enum(KINDS),
        label: text(160),
        price: decimal6,
        units: decimal6,
        amountCents: cents,
      }),
    )
    .max(3000),
  problems: z.array(z.string().max(400)).max(200),
});

/** A checked statement: the browser's problems are dropped and worked out again. */
export function checkedPlanStatement(input: unknown): PlanStatement {
  const base = planStatementSchema.omit({ problems: true }).parse(input);
  return { ...base, problems: planStatementProblems(base) };
}
