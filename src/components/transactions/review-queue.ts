import type { ReviewState } from "@/lib/actions/transactions";
import type { DialogState, Row } from "./rows";

/**
 * Quick review's queue (plain module): which transactions it walks through, in what order, and what
 * an undo puts back. The page keeps the order it started with; rows that arrive later join the end.
 */

/** What one review step can change on a row, as it was before the step. */
export function reviewStateOf(r: Pick<Row, "categoryId" | "categorizedBy" | "needsReview" | "isExcluded" | "isTransfer" | "transferUserSet">): ReviewState {
  return {
    categoryId: r.categoryId,
    categorizedBy: r.categorizedBy as ReviewState["categorizedBy"],
    needsReview: r.needsReview,
    isExcluded: r.isExcluded,
    isTransfer: r.isTransfer,
    transferUserSet: r.transferUserSet,
  };
}

/** A step the server hasn't answered yet, and what it changes. */
export interface OpenStep<S extends { id: string } = { id: string }> {
  step: S;
  changes: Partial<Row>;
}

/** A row with the steps still on their way: the next one starts from it, so its undo takes back that one alone. */
export function withOpenSteps<T extends { id: string }>(row: T, open: readonly OpenStep[]): T {
  return open.reduce((r, o) => (o.step.id === r.id ? { ...r, ...o.changes } : r), row);
}

/** The steps after one that failed: what each found on its row didn't come about. */
export function stepsAfterFailed<S extends { id: string; before: ReviewState }>(history: readonly S[], failed: S, changes: Partial<Row>): S[] {
  const at = history.indexOf(failed);
  const was = Object.fromEntries(Object.keys(changes).flatMap((k) => (k in failed.before ? [[k, failed.before[k as keyof ReviewState]]] : [])));
  return history.flatMap((s, i) => (i === at ? [] : [i > at && s.id === failed.id ? { ...s, before: { ...s.before, ...was } } : s]));
}

/** Rows quick review can act on: waiting for review, in an account the viewer edits. */
export function reviewable(r: Pick<Row, "needsReview" | "editable">): boolean {
  return r.needsReview && r.editable;
}

/** The walk: the order the page started with, then any newly waiting row (a sync, an import) at the end. */
export function queueIds(order: string[], fresh: Pick<Row, "id" | "needsReview" | "editable">[]): string[] {
  const known = new Set(order);
  return [...order, ...fresh.filter((r) => reviewable(r) && !known.has(r.id)).map((r) => r.id)];
}

/** The first position at or after `from` whose row still waits, else the end (`ids.length`). */
export function nextWaiting(ids: string[], from: number, waiting: (id: string) => boolean): number {
  for (let i = Math.max(0, from); i < ids.length; i++) if (waiting(ids[i])) return i;
  return ids.length;
}

/** The version an action reported for this row: single-row actions return `version`, bulk ones `versions` by id. */
export function reportedVersion(data: unknown, id: string): number | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { version?: unknown; versions?: Record<string, unknown> };
  const v = typeof d.version === "number" ? d.version : d.versions?.[id];
  return typeof v === "number" ? v : null;
}

/**
 * The newer of two copies of a row (the server's list and what this page last knew): a row quick review
 * settled leaves the server's list, so its own copy, kept current from each action's result, is the
 * one an edit dialog must show and send back.
 */
export function newerRow<T extends { version: number }>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.version > a.version ? b : a;
}

/**
 * The rows to read again after a dialog or a menu action: every one it acted on, whether or not the server's list still
 * holds it. The list a closing dialog's handler sees is the one from before the action's revalidation, so a row in it
 * may be about to leave with its old version.
 */
export function reloadIds(rowIds: readonly string[]): string[] {
  return [...new Set(rowIds.filter(Boolean))];
}

/** Rows read again, merged into what the page knows: the newer copy of each wins (`newerRow`). */
export function mergeReloaded<T extends { id: string; version: number }>(known: ReadonlyMap<string, T>, loaded: readonly T[]): Map<string, T> {
  const next = new Map(known);
  for (const r of loaded) next.set(r.id, newerRow(known.get(r.id), r)!);
  return next;
}

/** The rows a dialog acted on (an entry being added has none yet). */
export function dialogRowIds(d: DialogState): string[] {
  if (!d) return [];
  if (d.kind === "household") return d.ids;
  if (d.kind === "entry") return d.target.mode === "edit" ? [d.target.tx.id] : [];
  return [d.tx.id];
}

/** Where a waiting row's category came from, in words. */
export function suggestionSource(r: Pick<Row, "categorizedBy" | "categoryId" | "isSplit" | "isTransfer">): string {
  if (r.isTransfer) return "Marked as a transfer";
  if (r.isSplit) return r.categorizedBy === "rule" ? "Split by a rule" : "Split";
  if (!r.categoryId) return "No category yet";
  switch (r.categorizedBy) {
    case "ai":
      return "Suggested by AI";
    case "memory":
      return "From what you've picked before";
    case "rule":
      return "Set by a rule";
    case "provider":
      return "From the bank or the file";
    case "user":
      return "Picked by hand";
    default:
      return "Suggested";
  }
}
