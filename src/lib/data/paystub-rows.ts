// Cron-safe (no `server-only`): the forecast, and the low-balance job behind it, read a person's own stubs.
import type { paystubs } from "@/lib/db/schema";
import { emptyFigures, PAYSTUB_FIELDS, type PaystubDepositLine, type PaystubEarning, type PaystubField, type PaystubFigures } from "@/lib/import/paystub";
import type { Cents } from "@/lib/money";

/** Reading `paystubs` rows: their figures, the deposit split, and the digits an account is known by. */

export type PaystubRow = typeof paystubs.$inferSelect;
export type FigureColumns = { [K in keyof PaystubRow]: K extends `${string}Cents` ? K : never }[keyof PaystubRow];

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** Each figure's two columns: `grossCents` / `ytdGrossCents`, … */
export const FIGURE_COLUMNS = Object.fromEntries(
  PAYSTUB_FIELDS.map((f) => [f, { current: `${f}Cents`, ytd: `ytd${cap(f)}Cents` }]),
) as Record<PaystubField, { current: FigureColumns; ytd: FigureColumns }>;

export function figuresOf(row: PaystubRow): PaystubFigures {
  const out = emptyFigures();
  for (const f of PAYSTUB_FIELDS) out[f] = { current: row[FIGURE_COLUMNS[f].current] ?? null, ytd: row[FIGURE_COLUMNS[f].ytd] ?? null };
  return out;
}

export function figureValues(figures: PaystubFigures): Partial<Record<FigureColumns, Cents | null>> {
  const out: Partial<Record<FigureColumns, Cents | null>> = {};
  for (const f of PAYSTUB_FIELDS) {
    out[FIGURE_COLUMNS[f].current] = figures[f].current;
    out[FIGURE_COLUMNS[f].ytd] = figures[f].ytd;
  }
  return out;
}

/** A stub line saved as the deposit split, kept only when it is well-formed. */
export function depositSplitOf(row: Pick<PaystubRow, "depositSplit">): PaystubDepositLine[] {
  return (row.depositSplit ?? []).filter((d) => Number.isSafeInteger(d.cents) && d.cents > 0).map((d) => ({ last4: d.last4 ?? null, cents: d.cents }));
}

/** The saved earnings lines, kept only when well-formed (empty: typed in, or saved before they were kept). */
export function earningsOf(row: Pick<PaystubRow, "earnings">): PaystubEarning[] {
  const cents = (v: unknown): Cents | null => (Number.isSafeInteger(v) ? (v as Cents) : null);
  const decimal = (v: unknown) => (typeof v === "string" && /^\d+\.\d+$/.test(v) ? v : null);
  return (Array.isArray(row.earnings) ? row.earnings : [])
    .filter((e) => typeof e?.label === "string" && e.label)
    .map((e) => ({ label: e.label, hours: decimal(e.hours), rate: decimal(e.rate), cents: cents(e.cents), ytd: cents(e.ytd), untaxed: e.untaxed === true }));
}

/** Digits that identify an account (its mask, a number in its name), to find the one a stub's "XXXXXX1234" names. */
export function accountDigitsOf(a: { mask: string | null; name: string; customName: string | null }): string[] {
  return [a.mask ?? "", ...(`${a.customName ?? ""} ${a.name}`.match(/\d{3,}/g) ?? [])].filter(Boolean);
}
