/**
 * Report labels and links (plain module: Server and Client Components both use it).
 */
import { formatMonthLabel } from "@/lib/dates";
import type { FlowView, ReportPeriod, ReportRange } from "@/lib/finance/reports";

/** Bar hue per view: the same tokens as Overview's cash flow. */
export const VIEW_COLOR: Record<FlowView, string> = {
  spending: "var(--outflow)",
  income: "var(--inflow)",
  savings: "var(--networth)",
};

/** "Jan 2026 – Dec 2026 · Dec so far"; one month: "Dec 2026 so far" */
export function rangeLabel(range: ReportRange): string {
  const first = range.months[0];
  const last = range.months.at(-1) ?? first;
  const span =
    first === last ? formatMonthLabel(first, "short") : `${formatMonthLabel(first, "short")} – ${formatMonthLabel(last, "short")}`;
  if (!range.partialMonth) return span;
  return first === last ? `${span} so far` : `${span} · ${formatMonthLabel(range.partialMonth, "short").split(" ")[0]} so far`;
}

/** A target in words: "$167 of room left", "over by $40", "$300 to go", "reached". */
export function targetNote(t: { cents: number; direction: "under" | "reach" }, total: number, money: (c: number) => string): string {
  const left = t.cents - total;
  if (t.direction === "under") return left >= 0 ? `${money(left)} of room left` : `over by ${money(-left)}`;
  return left > 0 ? `${money(left)} to go` : "reached";
}

export type ReportName = "cash-flow" | "categories" | "year-over-year" | "merchants" | "merchant" | "fees";

/** The CSV download for what's on screen (scope and month come from the same cookies as the page). */
export function exportHref(report: ReportName, params: { period?: ReportPeriod; view?: FlowView; merchant?: string } = {}): string {
  const q = new URLSearchParams({ report });
  if (params.period && params.period !== "12m") q.set("period", params.period);
  if (params.view && params.view !== "spending") q.set("view", params.view);
  if (params.merchant) q.set("merchant", params.merchant);
  return `/api/reports/export?${q}`;
}

/** Where a category row's transactions are listed, or null (another member's pooled personal row). */
export function categoryTransactionsHref(row: { uncategorized: boolean; masked: boolean; categoryIds: string[] }): string | null {
  if (row.uncategorized) return "/transactions?filter=uncategorized";
  if (row.masked || row.categoryIds.length !== 1) return null;
  return `/transactions?category=${row.categoryIds[0]}`;
}

export function merchantHref(key: string, period: ReportPeriod): string {
  const q = new URLSearchParams({ merchant: key });
  if (period !== "12m") q.set("period", period);
  return `/reports/merchants?${q}`;
}
