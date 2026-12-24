import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertTriangle, Clock, KeyRound, Paperclip, Server, XCircle } from "lucide-react";
import { RunJobButton } from "@/components/settings/run-job-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isAdmin, requireSession } from "@/lib/auth/dal";
import { getReceiptsUsage, getSystemStatus } from "@/lib/data/system";
import { formatRelativeTime, formatTimeUntil } from "@/lib/dates";
import { formatBytes } from "@/lib/receipts/format";

export const metadata: Metadata = { title: "System · Settings" };

export default async function SystemSettingsPage() {
  const auth = await requireSession();
  if (!isAdmin(auth)) redirect("/settings");
  const [s, receipts] = await Promise.all([getSystemStatus(), getReceiptsUsage(auth)]);
  const folder = receipts.folder;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card className="gap-0 border-hairline pb-0">
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2">
            <Clock className="size-4" /> Background jobs
          </CardTitle>
          <CardDescription>
            In-process node-cron, server time zone <span className="font-medium">{s.timezone}</span>.{" "}
            {!s.cronEnabled ? "CRON_ENABLED=false — nothing runs on a schedule." : s.schedulerRunning ? "Scheduler is running." : "Scheduler is not running in this process."}
          </CardDescription>
        </CardHeader>
        <ul className="divide-y divide-hairline border-t border-hairline">
          {s.jobs.map((j) => (
            <li key={j.name} className="flex flex-wrap items-start gap-3 px-6 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  {j.label}
                  <code className="rounded bg-muted px-1.5 text-[11px] font-normal text-muted-foreground">{j.schedule}</code>
                  {j.status && (
                    <Badge variant="outline" className={j.status.ok ? "border-inflow/30 text-inflow" : "border-outflow/30 text-outflow"}>
                      {j.status.ok ? "OK" : "Failed"}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{j.description}</p>
                <p className="mt-0.5 text-xs text-muted-foreground" suppressHydrationWarning>
                  {j.status ? (
                    <>
                      Last run {formatRelativeTime(j.status.lastStartedAt)}
                      {j.status.durationMs !== null && <> · <span className="num">{j.status.durationMs}</span> ms</>}
                      {j.status.summary && <> · {j.status.summary}</>}
                      {j.status.error && <span className="text-outflow"> · {j.status.error}</span>}
                    </>
                  ) : (
                    "Not run yet"
                  )}
                  {j.nextRun && <> · next {formatTimeUntil(j.nextRun)}</>}
                </p>
              </div>
              <RunJobButton name={j.name} label={j.label} />
            </li>
          ))}
        </ul>
      </Card>
      <div className="grid content-start gap-6">
        <Card className="border-hairline">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4" /> Web Push
            </CardTitle>
            <CardDescription>
              {s.vapid
                ? s.vapid.source === "env"
                  ? "VAPID keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY."
                  : "VAPID keys were generated on first launch and are stored encrypted in the database."
                : "VAPID keys could not be loaded — check APP_ENCRYPTION_KEY."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-1 text-xs text-muted-foreground">
            <div>Subject: {s.vapidSubject}</div>
            {!s.app.appUrlSecure && <div className="text-warning">APP_URL is not https — browsers only allow push on HTTPS (or localhost).</div>}
          </CardContent>
        </Card>
        <Card className="border-hairline">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Server className="size-4" /> App
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-xs text-muted-foreground">
            <div>Version <span className="num">{s.app.version}</span> · Node {s.app.node}</div>
            <div>APP_URL {s.app.appUrl}</div>
            <div><span className="num">{s.app.migrations}</span> database migrations applied</div>
          </CardContent>
        </Card>
        <Card className="border-hairline">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Paperclip className="size-4" /> Receipts
            </CardTitle>
            <CardDescription>
              Photos and PDFs attached to transactions. Household backups list them but don’t carry the files: back this folder up with your
              server’s own backups.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-1.5 text-xs text-muted-foreground">
            <div>
              {/* A long host path (no spaces) must wrap, or it widens the card. */}
              Saved to <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground [overflow-wrap:anywhere]">{folder.path}</code>
              {folder.freeBytes !== null && <span className="num"> · {formatBytes(folder.freeBytes)} free</span>}
            </div>
            <div>
              <span className="num">{receipts.count}</span> {receipts.count === 1 ? "receipt" : "receipts"} you can open
              {receipts.count > 0 && <span className="num"> · {formatBytes(receipts.bytes)}</span>}
            </div>
            {folder.notAFolder && (
              <p className="flex items-start gap-1.5 text-outflow">
                <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                This path is a file, not a folder. Map a folder here instead.
              </p>
            )}
            {folder.exists && !folder.writable && (
              <p className="flex items-start gap-1.5 text-outflow">
                <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                Wyvern Money can’t write to this folder. Give the container’s user (uid 1001) write access to the server folder mapped here.
              </p>
            )}
            {folder.mounted === false && (
              <p className="flex items-start gap-1.5 text-warning [overflow-wrap:anywhere]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                This folder is inside the container and would be emptied whenever the container is recreated (every update), so receipts can’t be
                attached yet. Map it to a folder on your server: on Unraid, add a Path for {folder.path} in the container’s settings.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
