/** Which figure Budget → Year's cells show (plain module: the page reads it, the filter bar too). */
export const YEAR_SHOWS = ["used", "budgeted", "diff"] as const;
export type YearShow = (typeof YEAR_SHOWS)[number];
export const YEAR_SHOW_LABELS: Record<YearShow, string> = { used: "Actual", budgeted: "Budgeted", diff: "Difference" };

export function parseYearShow(v: unknown): YearShow {
  return typeof v === "string" && (YEAR_SHOWS as readonly string[]).includes(v) ? (v as YearShow) : "used";
}
