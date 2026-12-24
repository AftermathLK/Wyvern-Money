"use client";

import { ChevronDown, ExternalLink, KeyRound, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  connectSnaptradeAction,
  deleteConnectionAction,
  syncConnectionAction,
  updateConnectionSettingsAction,
} from "@/lib/actions/connections";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ConnectionView } from "@/lib/data/accounts";
import { formatRelativeTime } from "@/lib/dates";
import { PROVIDER_META } from "@/lib/providers/meta";
import { cn } from "@/lib/utils";
import { CONNECTION_STATUS, PROVIDER_ICONS, SYNC_STATUS } from "./labels";
import { usePlaidConnect } from "./plaid-connect";
import { toastSyncSummary } from "./sync-toast";

const SIMPLEFIN_DAILY_LIMIT = 24;

function ConnectionCard({ c }: { c: ConnectionView }) {
  const [syncing, startSync] = useTransition();
  const [busy, startBusy] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const plaid = usePlaidConnect({ connectionId: c.id });
  const Icon = PROVIDER_ICONS[c.provider];
  const status = CONNECTION_STATUS[c.status] ?? CONNECTION_STATUS.active;
  const isOwner = c.accessLevel === "owner";
  const canSync = c.accessLevel !== "viewer" && c.provider !== "manual";
  const quotaPct = Math.min(100, Math.round((c.requestsToday / SIMPLEFIN_DAILY_LIMIT) * 100));
  const lastLog = c.logs[0];

  function sync(fullResync = false) {
    startSync(async () => {
      const res = await callAction(() => syncConnectionAction({ connectionId: c.id, fullResync }), NO_ANSWER_READ);
      if (res.ok) toastSyncSummary(c.displayName, res.data);
      else toast.error(res.error);
    });
  }

  function updateSettings(patch: { includePending?: boolean; scheduledSyncEnabled?: boolean }) {
    startBusy(async () => {
      const res = await callAction(() => updateConnectionSettingsAction({ connectionId: c.id, ...patch }));
      if (!res.ok) toast.error(res.error);
    });
  }

  function openPortal() {
    startBusy(async () => {
      const res = await callAction(() => connectSnaptradeAction({ portal: true }));
      if (!res.ok) toast.error(res.error);
      else if (res.data.portalUrl) window.open(res.data.portalUrl, "_blank", "noopener,noreferrer");
    });
  }

  function remove() {
    startBusy(async () => {
      const res = await callAction(() => deleteConnectionAction({ connectionId: c.id }));
      if (res.ok) toast.success(`${c.displayName} removed.`);
      else toast.error(res.error);
      setConfirmDelete(false);
    });
  }

  return (
    <li className="rounded-xl border border-hairline bg-card">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-surface-raised">
          <Icon className="size-4 text-muted-foreground" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{c.displayName}</span>
            <Badge variant="outline" className={cn("h-5 text-[11px]", status.className)}>
              {status.label}
            </Badge>
            {c.environment && c.environment !== "production" && (
              <Badge variant="outline" className="h-5 text-[11px] capitalize text-muted-foreground">
                {c.environment}
              </Badge>
            )}
          </div>
          <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
            {PROVIDER_META[c.provider].name} · {c.accountCount} account{c.accountCount === 1 ? "" : "s"} ·{" "}
            {isOwner ? "linked by you" : `linked by ${c.ownerName}`} · synced {formatRelativeTime(c.lastSuccessAt)}
          </div>
        </div>

        {c.provider === "simplefin" && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="hidden w-28 gap-1 sm:grid">
                <div className="num flex justify-between text-[11px] text-muted-foreground">
                  <span>Today</span>
                  <span>
                    {c.requestsToday}/{SIMPLEFIN_DAILY_LIMIT}
                  </span>
                </div>
                <Progress
                  value={quotaPct}
                  className={cn("h-1.5", quotaPct >= 90 ? "[&>*]:bg-outflow" : quotaPct >= 60 ? "[&>*]:bg-warning" : "")}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent>SimpleFIN allows {SIMPLEFIN_DAILY_LIMIT} requests per day. Syncs pause when the quota is used.</TooltipContent>
          </Tooltip>
        )}

        <div className="flex items-center gap-1">
          {c.status === "reauth_required" && isOwner && c.provider === "plaid" && (
            <Button size="sm" variant="outline" onClick={plaid.start} disabled={plaid.busy}>
              {plaid.busy ? <Spinner /> : <KeyRound />} Sign in again
            </Button>
          )}
          {canSync && (
            <Button size="sm" variant="outline" onClick={() => sync(false)} disabled={syncing || c.isRunning}>
              {syncing || c.isRunning ? <Spinner /> : <RefreshCw />} Sync now
            </Button>
          )}
          {(isOwner || canSync) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={`More for ${c.displayName}`} disabled={busy}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {isOwner && c.provider !== "manual" && (
                  <>
                    <DropdownMenuLabel>Connection</DropdownMenuLabel>
                    <DropdownMenuCheckboxItem
                      checked={c.settings.scheduledSyncEnabled !== false}
                      onCheckedChange={(v) => updateSettings({ scheduledSyncEnabled: !!v })}
                    >
                      Scheduled sync
                    </DropdownMenuCheckboxItem>
                    {c.provider === "simplefin" && (
                      <DropdownMenuCheckboxItem
                        checked={!!c.settings.includePending}
                        onCheckedChange={(v) => updateSettings({ includePending: !!v })}
                      >
                        Include pending transactions
                      </DropdownMenuCheckboxItem>
                    )}
                    <DropdownMenuItem onSelect={() => sync(true)}>
                      <RefreshCw /> Full re-sync
                    </DropdownMenuItem>
                    {c.provider === "plaid" && (
                      <DropdownMenuItem onSelect={plaid.start}>
                        <KeyRound /> Update login (Plaid)
                      </DropdownMenuItem>
                    )}
                    {c.provider === "snaptrade" && (
                      <DropdownMenuItem onSelect={openPortal}>
                        <ExternalLink /> Link another brokerage
                      </DropdownMenuItem>
                    )}
                  </>
                )}
                {isOwner && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
                      <Trash2 /> Remove connection…
                    </DropdownMenuItem>
                  </>
                )}
                {!isOwner && <DropdownMenuLabel className="font-normal text-muted-foreground">Only {c.ownerName} can change this connection.</DropdownMenuLabel>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {c.lastError && c.status !== "active" && (
        <p className="mx-4 mb-3 rounded-lg border border-outflow/25 bg-outflow-muted px-3 py-2 text-xs text-outflow">{c.lastError}</p>
      )}

      {c.logs.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group flex w-full items-center gap-2 border-t border-hairline px-4 py-2 text-left text-xs text-muted-foreground hover:text-foreground">
            <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
            Sync history
            {lastLog && (
              <span className={cn("ml-auto capitalize", SYNC_STATUS[lastLog.status])}>
                last: {lastLog.status}
                {isOwner && lastLog.warnings.length ? ` · ${lastLog.warnings.length} warning${lastLog.warnings.length === 1 ? "" : "s"}` : ""}
              </span>
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="divide-y divide-hairline border-t border-hairline text-xs">
              {c.logs.map((l) => (
                <li key={l.id} className="grid gap-1 px-4 py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={cn("font-medium capitalize", SYNC_STATUS[l.status])}>{l.status}</span>
                    <span className="text-muted-foreground capitalize">{l.trigger}</span>
                    <span className="text-muted-foreground" suppressHydrationWarning>
                      {formatRelativeTime(l.startedAt)}
                    </span>
                    {l.counts && (
                      <span className="num ml-auto text-muted-foreground">
                        +{l.counts.added} / ~{l.counts.updated} / −{l.counts.removed}
                        {l.durationMs !== null && ` · ${(l.durationMs / 1000).toFixed(1)}s`}
                      </span>
                    )}
                  </div>
                  {l.error && <div className="text-outflow">{l.error}</div>}
                  {l.warnings.map((w, i) => (
                    <div key={i} className="text-warning">
                      {w}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}

      {plaid.dialog}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {c.displayName}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes its {c.accountCount} account{c.accountCount === 1 ? "" : "s"}, their transactions and
              balance history from Wyvern Money{c.provider === "plaid" ? ", and removes the Item at Plaid" : ""}. This cannot
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove} disabled={busy}>
              Remove permanently
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

export function ConnectionsPanel({ connections }: { connections: ConnectionView[] }) {
  if (!connections.length) {
    return (
      <p className="rounded-xl border border-dashed border-hairline p-6 text-center text-sm text-muted-foreground">
        No connections in this scope yet.
      </p>
    );
  }
  return (
    <ul className="grid grid-cols-1 gap-3">
      {connections.map((c) => (
        <ConnectionCard key={c.id} c={c} />
      ))}
    </ul>
  );
}
