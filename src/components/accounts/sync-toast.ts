import { toast } from "sonner";
import type { SyncSummaryView } from "@/lib/providers/sync-view";

export function toastSyncSummary(name: string, s: SyncSummaryView) {
  const c = s.counts;
  const parts = c
    ? [
        c.added && `${c.added} new`,
        c.updated && `${c.updated} updated`,
        c.removed && `${c.removed} removed`,
        c.transfersDetected && `${c.transfersDetected} transfer pair${c.transfersDetected === 1 ? "" : "s"}`,
      ].filter(Boolean)
    : [s.message];
  const detail = parts.length ? parts.join(" · ") : "No new transactions";
  if (s.status === "success") toast.success(`${name} synced`, { description: detail });
  else if (s.status === "partial")
    toast.warning(`${name} synced with warnings`, { description: [detail, ...s.warnings.slice(0, 3)].join("\n") });
  else if (s.status === "skipped") toast.info(`${name}: sync skipped`, { description: s.message });
  else toast.error(`${name}: sync failed`, { description: s.message });
}
