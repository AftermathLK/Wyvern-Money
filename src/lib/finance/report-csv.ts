/**
 * CSV output for the Reports pages (pure). Money is written as plain decimals ("-12.34"), months as
 * "2026-03", percentages as plain numbers ("12.5" = 12.5%). Text cells are always quoted, and any
 * that a spreadsheet would run as a formula (leading = + - @ tab or CR) gets a leading apostrophe:
 * payees and category names come from bank data and other people.
 */
import type { ISODate } from "@/lib/dates";
import { centsToDecimalString, type Cents } from "@/lib/money";
import { FEE_KIND_LABELS, type FeeKind } from "./fees";
import type { CashFlowReport, CategoryMatrix, MerchantRow, YoyComparison } from "./reports";

export interface CsvNumber {
  num: string;
}
export type CsvCell = string | CsvNumber | null;

const NUMERIC_RE = /^-?\d+(\.\d+)?$/;
const FORMULA_RE = /^[=+\-@\t\r]/;

export const csvMoney = (cents: Cents): CsvNumber => ({
  num: centsToDecimalString(cents),
});

/** Basis points as a percentage with two decimals, exactly: 1234 → "12.34", -5 → "-0.05". */
export function bpsToPercentString(bps: number): string {
  const neg = bps < 0;
  const abs = Math.abs(Math.trunc(bps));
  const s = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return neg && abs !== 0 ? `-${s}` : s;
}

export const csvPercent = (bps: number | null): CsvCell => (bps === null ? null : { num: bpsToPercentString(bps) });

function textCell(s: string): string {
  const safe = FORMULA_RE.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function cell(c: CsvCell): string {
  if (c === null) return "";
  if (typeof c === "string") return textCell(c);
  return NUMERIC_RE.test(c.num) ? c.num : textCell(c.num);
}

/** RFC 4180 CSV with a UTF-8 byte-order mark (so spreadsheet apps read accents right) and CRLF lines. */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  return `﻿${[header.map(textCell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n")}\r\n`;
}

/** "wyvern-money-cash-flow-2025-01-01-to-2025-12-31.csv" */
export function reportFileName(report: string, from: ISODate, to: ISODate): string {
  return `wyvern-money-${report}-${from}-to-${to}.csv`;
}

// -------------------------------------------------------------------------------------------------
// One builder per report
// -------------------------------------------------------------------------------------------------

export function cashFlowCsv(r: CashFlowReport): string {
  const line = (label: string, f: CashFlowReport["total"], note: string | null): CsvCell[] => [
    label,
    csvMoney(f.incomeCents),
    csvMoney(f.expenseCents),
    csvMoney(f.savingsCents),
    csvMoney(f.netCents),
    csvPercent(f.savingsRateBps),
    note,
  ];
  const rows = r.rows.map((m) => line(m.month, m, m.partial ? "so far" : null));
  rows.push(line("Total", r.total, null));
  if (r.average) rows.push(line("Monthly average", r.average, "full months"));
  return toCsv(["Month", "Income", "Spending", "Set aside", "Net", "Savings rate %", "Note"], rows);
}

export function categoryCsv(m: CategoryMatrix): string {
  const rows: CsvCell[][] = [];
  for (const g of m.groups) {
    for (const r of g.rows) {
      rows.push([
        g.label,
        r.label,
        ...r.cells.map(csvMoney),
        csvMoney(r.total),
        r.average === null ? null : csvMoney(r.average),
        csvPercent(r.shareBps),
      ]);
    }
  }
  rows.push([
    "",
    "Total",
    ...m.cells.map(csvMoney),
    csvMoney(m.total),
    m.average === null ? null : csvMoney(m.average),
    m.total > 0 ? csvPercent(10000) : null,
  ]);
  return toCsv(["Group", "Category", ...m.months, "Total", "Monthly average", "Share %"], rows);
}

/** The category comparison (the monthly chart has its own table on the page). */
export function yoyCsv(c: YoyComparison, thisYear: number): string {
  const rows: CsvCell[][] = c.rows.map((r) => [
    r.groupLabel,
    r.label,
    csvMoney(r.lastCents),
    csvMoney(r.thisCents),
    csvMoney(r.changeCents),
    csvPercent(r.changeBps),
  ]);
  rows.push(["", "Total", csvMoney(c.lastCents), csvMoney(c.thisCents), csvMoney(c.changeCents), csvPercent(c.changeBps)]);
  return toCsv(["Group", "Category", `${thisYear - 1} to date`, `${thisYear} to date`, "Change", "Change %"], rows);
}

export function merchantsCsv(rows: MerchantRow[]): string {
  return toCsv(
    ["Merchant", "Spending", "Transactions", "Average", "Last seen", "Share %"],
    rows.map((r) => [
      r.name,
      csvMoney(r.spendCents),
      { num: String(r.count) },
      csvMoney(r.averageCents),
      r.lastDate,
      csvPercent(r.shareBps),
    ]),
  );
}

export interface MerchantCsvItem {
  date: ISODate;
  payee: string;
  account: string;
  category: string;
  amountCents: Cents;
}

/** One merchant's line items in the period. */
export function merchantDetailCsv(items: MerchantCsvItem[]): string {
  return toCsv(
    ["Date", "Payee", "Account", "Category", "Amount"],
    items.map((it) => [it.date, it.payee, it.account, it.category, csvMoney(it.amountCents)]),
  );
}

export interface FeeCsvItem {
  date: string;
  payee: string;
  account: string;
  kind: FeeKind;
  homeLoan: boolean;
  reversal: boolean;
  amountCents: Cents;
}

/** Reports → Fees: every fee row of the period, as the bank shows it (money out negative). */
export function feesCsv(items: FeeCsvItem[]): string {
  return toCsv(
    ["Date", "Payee", "Account", "Kind", "Home loan interest", "Given back", "Amount"],
    items.map((it) => [it.date, it.payee, it.account, FEE_KIND_LABELS[it.kind], it.homeLoan ? "yes" : "no", it.reversal ? "yes" : "no", csvMoney(it.amountCents)]),
  );
}
