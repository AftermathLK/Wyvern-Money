import type { SyncSummary } from "./sync-engine";

/**
 * What the browser hears of a sync (plain). A connection can hold its owner's personal accounts beside the shared ones, so another member
 * learns only that it synced, when, and whether it worked: how many accounts or transactions, how long it took and the
 * provider's own words (which may name an account) are for the person who linked it. Each answer for others is written out
 * field by field, so a new field stays private until someone decides otherwise.
 */

/** What came in, over all of a connection's accounts. */
export type SyncCounts = Pick<SyncSummary, "accounts" | "added" | "updated" | "removed" | "transfersDetected">;

export interface SyncSummaryView {
  status: SyncSummary["status"];
  message: string;
  /** Null on another member's connection. */
  counts: SyncCounts | null;
  warnings: string[];
}

export function summaryView(s: SyncSummary, viewerIsOwner = true): SyncSummaryView {
  if (viewerIsOwner) {
    const { accounts, added, updated, removed, transfersDetected } = s;
    return { status: s.status, message: s.message, counts: { accounts, added, updated, removed, transfersDetected }, warnings: s.warnings };
  }
  const message =
    s.status === "error"
      ? "The person who linked it can see why."
      : s.status !== "skipped"
        ? "Up to date."
        : s.errorCode === "rate_limit"
          ? "The provider's limit for today is reached."
          : s.message; // the app's own reasons: already running, paused
  return { status: s.status, message, counts: null, warnings: s.warnings.length ? ["The person who linked it can see the details."] : [] };
}

export interface SyncLogView {
  id: string;
  trigger: string;
  status: string;
  startedAt: Date;
  /** Null on another member's connection, like `counts`. */
  durationMs: number | null;
  counts: { added: number; updated: number; removed: number } | null;
  warnings: string[];
  error: string | null;
}

/** One line of a connection's sync history as a member who didn't link it sees it. */
export function logForOthers(l: SyncLogView, ownerName: string): SyncLogView {
  return {
    id: l.id,
    trigger: l.trigger,
    status: l.status,
    startedAt: l.startedAt,
    durationMs: null,
    counts: null,
    warnings: l.warnings.length ? [`It synced with warnings; ${ownerName} can see them.`] : [],
    error: l.error ? `It couldn't sync; ${ownerName} can see why.` : null,
  };
}
