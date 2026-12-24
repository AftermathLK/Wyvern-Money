/**
 * The yearly tax summary as CSV (pure): one row per counted transaction, then each line's total.
 * Same quoting and formula guard as the Reports CSVs (`report-csv.ts`).
 */
import type { TaxLine } from "@/lib/db/schema";
import type { ISODate } from "@/lib/dates";
import type { Cents } from "@/lib/money";
import { KIND_LABELS, type CollectibleKind, type SaleTotals, type SoldRow } from "./collections";
import { csvMoney, toCsv, type CsvCell } from "./report-csv";
import { TAX_LINES, TAX_SECTIONS, type TaxVia } from "./tax";

export interface TaxCsvRow {
  date: ISODate;
  accountName: string;
  payee: string;
  categoryLabel: string | null;
  cents: Cents;
  via: TaxVia;
}

export interface TaxCsvLine {
  line: TaxLine;
  cents: Cents;
  rows: TaxCsvRow[];
}

export const TAX_VIA_LABELS: Record<TaxVia, string> = {
  tag: "Set on the transaction",
  investment: "Investment income type",
  category: "Category",
};

export function taxYearCsv(lines: readonly TaxCsvLine[]): string {
  const sectionLabel = new Map(TAX_SECTIONS.map((s) => [s.id, s.label]));
  const out: CsvCell[][] = [];
  for (const l of lines) {
    const info = TAX_LINES[l.line];
    const section = sectionLabel.get(info.section) ?? info.section;
    for (const r of l.rows) {
      out.push([section, info.label, info.form, r.date, r.accountName, r.payee, r.categoryLabel, csvMoney(r.cents), TAX_VIA_LABELS[r.via]]);
    }
    out.push([section, info.label, info.form, null, null, "Total", null, csvMoney(l.cents), null]);
  }
  return toCsv(["Section", "Tax line", "Form", "Date", "Account", "Payee", "Category", "Amount", "Counted by"], out);
}

/** "wyvern-money-taxes-2026.csv" */
export const taxFileName = (year: number) => `wyvern-money-taxes-${year}.csv`;

export interface CollectibleCsvItem {
  collection: string;
  kind: CollectibleKind;
  name: string;
  setName: string | null;
  number: string | null;
  grade: string | null;
  quantity: number;
  boughtOn: ISODate;
}

/** The year's collectible sales: short-term rows, their total, long-term rows, their total, then all of them. */
export function collectiblesSoldCsv(sold: { rows: SoldRow<CollectibleCsvItem>[]; short: SaleTotals; long: SaleTotals; all: SaleTotals }): string {
  const out: CsvCell[][] = [];
  const total = (label: string, t: SaleTotals): CsvCell[] => [
    label, null, "Total", null, null, null, null, { num: String(t.count) }, null, null, null,
    csvMoney(t.proceeds), csvMoney(t.sellingCosts), csvMoney(t.cost), csvMoney(t.otherCosts), csvMoney(t.basis), csvMoney(t.gain),
  ];
  for (const [long, label] of [[false, "Held a year or less"], [true, "Held over a year"]] as const) {
    const rows = sold.rows.filter((r) => r.longTerm === long);
    if (!rows.length) continue;
    for (const r of rows) {
      const i = r.item;
      out.push([
        label, i.collection, i.name, KIND_LABELS[i.kind], i.setName, i.number, i.grade, { num: String(i.quantity) },
        i.boughtOn, r.soldOn, { num: String(r.heldDays) },
        csvMoney(r.proceeds), csvMoney(r.sellingCosts), csvMoney(r.cost), csvMoney(r.otherCosts), csvMoney(r.basis), csvMoney(r.gain),
      ]);
    }
    out.push(total(label, long ? sold.long : sold.short));
  }
  if (sold.rows.length) out.push(total("All", sold.all));
  return toCsv(
    ["Term", "Collection", "Item", "Kind", "Set", "Number", "Grade", "Quantity", "Bought", "Sold", "Days held", "Sold for", "Selling costs", "Cost", "Other costs", "Cost with other costs", "Gain"],
    out,
  );
}

/** "wyvern-money-collectibles-sold-2026.csv" */
export const collectiblesFileName = (year: number) => `wyvern-money-collectibles-sold-${year}.csv`;
