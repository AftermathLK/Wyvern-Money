/**
 * Notification kinds as the UI groups them. Plain module (no db): shared by the bell drawer,
 * Settings and the server engine.
 */
import type { NotificationType } from "@/lib/db/schema/enums";

export type NotificationFilter = "all" | "unread" | "transactions" | "budget" | "bills" | "connections" | "digests" | "system";

export const NOTIFICATION_FILTERS: { value: NotificationFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unread", label: "Unread" },
  { value: "transactions", label: "Transactions" },
  { value: "budget", label: "Budget" },
  { value: "bills", label: "Bills & cash" },
  { value: "connections", label: "Connections" },
  { value: "digests", label: "Digests" },
  { value: "system", label: "Security & system" },
];

export const FILTER_TYPES: Record<Exclude<NotificationFilter, "all" | "unread">, NotificationType[]> = {
  transactions: ["large_transaction", "fee", "refund", "collectible"],
  budget: ["budget_warning", "budget_exceeded"],
  bills: ["bill_upcoming", "low_balance", "subscription"],
  connections: ["connection_error", "sync_complete"],
  digests: ["digest"],
  system: ["security", "system"],
};

export const TYPE_LABEL: Record<NotificationType, string> = {
  large_transaction: "Large transaction",
  budget_warning: "Budget warning",
  budget_exceeded: "Budget exceeded",
  bill_upcoming: "Upcoming bill",
  low_balance: "Low balance ahead",
  subscription: "Subscription",
  fee: "Fee charged",
  refund: "Refund",
  collectible: "Collection price",
  connection_error: "Connection",
  sync_complete: "Sync",
  digest: "Digest",
  security: "Security",
  system: "System",
};

/** Budget thresholds in basis points of the month's allowance. */
export const BUDGET_THRESHOLDS_BPS = [8000, 10000] as const;

/** Local "minutes after midnight" → "HH:MM". */
export function minutesToTime(m: number | null | undefined): string {
  if (m === null || m === undefined) return "";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function timeToMinutes(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (h > 23 || mm > 59) return null;
  return h * 60 + mm;
}

/** True when `nowMinutes` falls in [start, end) — windows may wrap past midnight (22:00 → 07:00). */
export function inQuietWindow(nowMinutes: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? nowMinutes >= start && nowMinutes < end : nowMinutes >= start || nowMinutes < end;
}
