import type { TxView } from "@/lib/data/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import { sumCents } from "@/lib/money";
import type { EntryTarget } from "./entry-dialog";

/**
 * The transactions list's rows and filters (plain module: the page reads the filter names, the table
 * and quick review the rest).
 */

export const STATUS_FILTERS = {
  all: "All transactions",
  review: "Needs review",
  uncategorized: "Uncategorized",
  transfers: "Transfers",
  excluded: "Excluded",
  split: "Split",
  pending: "Pending",
  receipts: "With receipts",
} as const;
export type StatusFilter = keyof typeof STATUS_FILTERS;

export function isStatusFilter(v: unknown): v is StatusFilter {
  return typeof v === "string" && Object.keys(STATUS_FILTERS).includes(v);
}

/** A transaction as listed: its account's name, and whether the viewer may edit it. */
export type Row = TxView & { accountName: string; editable: boolean };

export type Direction = "all" | "in" | "out";

export type DialogState =
  | { kind: "split"; tx: Row }
  | { kind: "household"; ids: string[]; initial: SplitShares | null }
  | { kind: "notes"; tx: Row }
  | { kind: "receipts"; tx: Row }
  | { kind: "tax"; tx: Row }
  | { kind: "link"; tx: Row }
  | { kind: "entry"; target: EntryTarget }
  | { kind: "delete"; tx: Row }
  | { kind: "refund"; tx: Row }
  | { kind: "history"; tx: Row }
  | null;

export interface RowFilters {
  text: string;
  status: StatusFilter;
  direction: Direction;
  accountIds: string[];
  /** undefined = any category, null = uncategorized. */
  categoryId: string | null | undefined;
}

export const NO_FILTERS: RowFilters = { text: "", status: "all", direction: "all", accountIds: [], categoryId: undefined };

export function filtersActive(f: RowFilters): boolean {
  return !!f.text || f.status !== "all" || f.direction !== "all" || f.accountIds.length > 0 || f.categoryId !== undefined;
}

/**
 * Is a row in view? Rows of accounts left out of cash flow (`outside`: investment and retirement accounts unless their
 * owner turned them in) show only when asked for, or when their account is picked in the account filter.
 */
export function inCashFlowView(r: Pick<Row, "accountId">, outside: ReadonlySet<string>, showOutside: boolean, pickedIds: readonly string[]): boolean {
  return showOutside || !outside.has(r.accountId) || pickedIds.includes(r.accountId);
}

/** Does a row pass the toolbar's filters? Text matches payee, bank text, notes, tags and category name. */
export function matchesFilters(r: Row, f: RowFilters, categoryLabels: Record<string, string>): boolean {
  const needle = f.text.trim().toLowerCase();
  if (needle) {
    const hay = `${r.payee} ${r.rawDescription} ${r.notes ?? ""} ${r.tags.join(" ")} ${r.categoryId ? (categoryLabels[r.categoryId] ?? "") : ""}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  if (f.accountIds.length && !f.accountIds.includes(r.accountId)) return false;
  if (f.direction === "in" && r.amountCents <= 0) return false;
  if (f.direction === "out" && r.amountCents >= 0) return false;
  if (f.categoryId !== undefined) {
    const ids = r.isSplit ? r.splits.map((s) => s.categoryId) : [r.categoryId];
    if (!ids.includes(f.categoryId)) return false;
  }
  switch (f.status) {
    case "review":
      return r.needsReview;
    case "uncategorized":
      return !r.isSplit && !r.isTransfer && !r.categoryId;
    case "transfers":
      return r.isTransfer;
    case "excluded":
      return r.isExcluded;
    case "split":
      return r.isSplit;
    case "pending":
      return r.status === "pending";
    case "receipts":
      return r.receipts.length > 0;
    default:
      return true;
  }
}

/**
 * Inflow, outflow and net of the rows, transfers and excluded rows left out (as on Overview). In one currency: the
 * household's (`home`), or the rows' own when none is in it; rows in another aren't added up, only counted (`leftOut`).
 */
export function flowTotals(rows: Pick<Row, "amountCents" | "isTransfer" | "isExcluded" | "currency">[], home: string) {
  const flows = rows.filter((r) => !r.isTransfer && !r.isExcluded);
  const currency = flows.some((r) => r.currency === home) ? home : (flows[0]?.currency ?? home);
  const counted = flows.filter((r) => r.currency === currency);
  const inflow = sumCents(counted.filter((r) => r.amountCents > 0).map((r) => r.amountCents));
  const outflow = sumCents(counted.filter((r) => r.amountCents < 0).map((r) => r.amountCents));
  return { inflow, outflow, net: inflow + outflow, currency, leftOut: flows.length - counted.length };
}
