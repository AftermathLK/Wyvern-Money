import type { ImportProfileView } from "@/lib/data/imports";
import type { ImportMapping } from "@/lib/db/schema/types";
import { detectDateFormats, parseCsv, resolveColumn, startsWithData, writesDecimalComma, type DateFormat, type Delimiter, type TxMappingOptions } from "@/lib/import/csv";
import { columnRefs, guessColumn, type LoadedFile } from "./shared";

/** Column mapping helpers shared by the one-file and several-files importers (browser only). */

export type Options = TxMappingOptions & { delimiter: Delimiter };

export const DEFAULT_OPTIONS: Options = {
  hasHeader: true,
  dateFormat: "YYYY-MM-DD",
  amountMode: "single",
  invertAmounts: false,
  decimalComma: false,
  delimiter: ",",
};

export function autoMapping(headers: string[]): ImportMapping {
  const date = guessColumn(headers, [/^(transaction |trans\.? |posted |posting )?date$/i, /date/i]);
  const description = guessColumn(headers, [/^description$/i, /desc/i, /payee|merchant|name/i, /memo|details/i], [date]);
  const amount = guessColumn(headers, [/^amount$/i, /amount|amt/i], [date, description]);
  const debit = amount ? undefined : guessColumn(headers, [/debit|withdrawal|money out/i], [date, description]);
  const credit = amount ? undefined : guessColumn(headers, [/credit|deposit|money in/i], [date, description, debit]);
  const category = guessColumn(headers, [/categ/i], [date, description, amount]);
  const account = guessColumn(headers, [/^account( name)?$/i], [date, description, amount, category]);
  const notes = guessColumn(headers, [/^notes?$/i, /memo/i], [date, description, amount, category, account]);
  return { date: date ?? "", description: description ?? "", amount, debit, credit, category, account, notes };
}

export function matchByName<T extends { id: string; name: string }>(options: T[], value: string): string | undefined {
  const v = value.trim().toLowerCase();
  const tail = v.split(/[:>/]/).at(-1)?.trim();
  return (options.find((o) => o.name.toLowerCase() === v) ?? options.find((o) => o.name.toLowerCase() === tail))?.id;
}

export function mappingReady(mapping: ImportMapping, opts: Options): boolean {
  return !!(mapping.date && mapping.description && (opts.amountMode === "single" ? mapping.amount : mapping.debit && mapping.credit));
}

/** A saved mapping fits when every column it needs is in the file's header row. */
export function profileFits(p: ImportProfileView, f: LoadedFile): boolean {
  const headers = f.rows[0]?.map((h) => h.trim()) ?? [];
  return p.hasHeader && [p.mapping.date, p.mapping.description, p.mapping.amount ?? p.mapping.debit].every((c) => c && resolveColumn(c, headers) >= 0);
}

export interface Setup {
  file: LoadedFile;
  opts: Options;
  mapping: ImportMapping;
  /** The saved mapping that was applied, if any. */
  profile: ImportProfileView | null;
  profileName: string;
}

export function applyProfile(p: ImportProfileView, f: LoadedFile): Setup {
  const rows = p.delimiter !== f.delimiter ? parseCsv(f.text, p.delimiter).rows : f.rows;
  return {
    file: { ...f, rows, delimiter: p.delimiter },
    opts: { hasHeader: p.hasHeader, dateFormat: p.dateFormat, amountMode: p.amountMode, invertAmounts: p.invertAmounts, decimalComma: p.decimalComma, delimiter: p.delimiter },
    mapping: p.mapping,
    profile: p,
    profileName: p.name,
  };
}

/** Do the amounts of these columns read only with a decimal comma? */
export function decimalCommaIn(f: LoadedFile, m: ImportMapping, hasHeader: boolean): boolean {
  const headers = hasHeader ? (f.rows[0]?.map((h) => h.trim()) ?? []) : null;
  const cols = [m.amount, m.debit, m.credit].flatMap((c) => (c ? [resolveColumn(c, headers)] : [])).filter((i) => i >= 0);
  return writesDecimalComma(f.rows.slice(hasHeader ? 1 : 0, 200).flatMap((r) => cols.map((i) => r[i] ?? "")));
}

/** Formats that read the dates in this column, of all of these files together: one file's 21st settles what another's 3rd leaves open. */
export function dateFormatsIn(files: LoadedFile[], column: string, hasHeader: boolean): DateFormat[] {
  if (!column) return [];
  return detectDateFormats(
    files.flatMap((f) => {
      const i = resolveColumn(column, hasHeader ? (f.rows[0]?.map((h) => h.trim()) ?? []) : null);
      return i < 0 ? [] : f.rows.slice(hasHeader ? 1 : 0, 1000).map((r) => r[i] ?? "");
    }),
  );
}

/** First guess for a new file: a saved mapping that fits, else columns guessed from the header names. */
export function detectSetup(f: LoadedFile, profiles: ImportProfileView[], base: Options = DEFAULT_OPTIONS, alike: LoadedFile[] = [f]): Setup {
  const fits = profiles.find((p) => p.kind === "transactions" && profileFits(p, f));
  if (fits) return applyProfile(fits, f);
  const refs = columnRefs(f.rows, true);
  const hasHeader = !startsWithData(f.rows[0]);
  const m = hasHeader ? autoMapping(refs) : { date: "", description: "" };
  const formats = dateFormatsIn(alike, m.date, hasHeader);
  return {
    file: f,
    opts: {
      ...base,
      decimalComma: base.decimalComma || decimalCommaIn(f, m, hasHeader),
      hasHeader,
      delimiter: f.delimiter,
      dateFormat: formats[0] ?? base.dateFormat,
      amountMode: m.amount || !(m.debit && m.credit) ? "single" : "debit_credit",
    },
    mapping: m,
    profile: null,
    profileName: f.name.replace(/\.[^.]+$/, "").slice(0, 60),
  };
}

/**
 * Files exported in the same format share one mapping: same separator and the same header row (or,
 * without a header, the same number of columns).
 */
export function formatKey(f: LoadedFile): string {
  const first = f.rows[0] ?? [];
  if (startsWithData(first)) return `${f.delimiter}|#${Math.max(0, ...f.rows.slice(0, 20).map((r) => r.length))}`;
  return `${f.delimiter}|${first.map((h) => h.trim().toLowerCase()).join("\u0001")}`;
}
