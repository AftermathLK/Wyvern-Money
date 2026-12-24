"use client";

import { AlertTriangle, CalendarClock, CheckCircle2, Download, KeyRound, Play, PowerOff, ShieldCheck, XCircle } from "lucide-react";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PassphraseHint, passphraseTooShort } from "@/components/settings/passphrase-hint";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { deleteBackupScheduleAction, runBackupNowAction, saveBackupScheduleAction } from "@/lib/actions/backup";
import { BACKUP_PASSPHRASE_MIN } from "@/lib/backup/constants";
import type { BackupRun } from "@/lib/backup/scheduled";
import { callAction } from "@/lib/call-action";
import type { ScheduledBackupView } from "@/lib/data/backup";
import { formatDateTime, formatRelativeTime, formatTimeUntil } from "@/lib/dates";
import { cn } from "@/lib/utils";

type OwnerInfo = NonNullable<ScheduledBackupView["owner"]>;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

const noopSubscribe = () => () => {};

/**
 * Times depend on the clock and on the browser’s time zone, which the server can’t know. They are rendered in the
 * browser only (a placeholder on the server), so hydration never meets a different string.
 */
function useWhen(): (format: () => string) => string {
  const inBrowser = useSyncExternalStore(noopSubscribe, () => true, () => false);
  return (format) => (inBrowser ? format() : "…");
}

function describeSchedule(expr: string, timeZone: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(expr.trim());
  if (!m) return `on the schedule ${expr} (${timeZone})`;
  const time = new Date(Date.UTC(2000, 0, 1, Number(m[2]), Number(m[1]))).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `every night at ${time} (${timeZone})`;
}

function runToast(run: BackupRun, okText: string) {
  if (run.ok) toast.success(`${okText} ${run.bytes !== null ? `(${formatBytes(run.bytes)})` : ""}`.trim());
  else toast.error(`The backup failed: ${run.error ?? "unknown error"}`);
}

export function ScheduledBackupCard({ view, twoFactor }: { view: ScheduledBackupView; twoFactor: boolean }) {
  const when = useWhen();
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="size-4" /> Nightly backups
        </CardTitle>
        <CardDescription>
          {view.owner
            ? "An encrypted backup of the whole household saved on the server every night, with older ones thinned out automatically."
            : view.enabled
              ? `${view.setByName ?? "The household owner"} turned on nightly encrypted backups of the whole household${view.setAt ? ` on ${when(() => formatDateTime(view.setAt!))}` : ""}. Each one holds every member’s data, your personal accounts included, and opens only with ${view.setByName ? `${view.setByName}’s` : "the owner’s"} backup passphrase.`
              : "Nightly backups are off. Only the household owner can turn them on."}
        </CardDescription>
      </CardHeader>
      {view.owner ? (
        <OwnerPanel view={view} o={view.owner} twoFactor={twoFactor} />
      ) : (
        view.enabled && (
          <CardContent className="text-xs text-muted-foreground">
            Last backup: {view.lastSuccessAt ? when(() => formatRelativeTime(view.lastSuccessAt!)) : "none yet"}
          </CardContent>
        )
      )}
    </Card>
  );
}

function FolderLine({ folder }: { folder: OwnerInfo["folder"] }) {
  return (
    <div className="grid gap-1.5 text-xs">
      <p className="text-muted-foreground">
        {/* A long host path (no spaces) must wrap, or it widens the card and the card scrolls sideways. */}
        Saved to <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground [overflow-wrap:anywhere]">{folder.path}</code>
        {folder.freeBytes !== null && <span className="num"> · {formatBytes(folder.freeBytes)} free</span>}
      </p>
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
          This folder is inside the container, so its backups are lost whenever the container is recreated (every update). Map it to a folder on
          your server: on Unraid, add a Path for {folder.path} in the container’s settings.
        </p>
      )}
    </div>
  );
}

function SavedFiles({ files, enabled }: { files: OwnerInfo["files"]; enabled: boolean }) {
  const when = useWhen();
  return (
    <>
      <Separator className="bg-hairline" />
      <div className="grid gap-2">
        <h3 className="text-sm font-medium">
          Saved backups <span className="num text-muted-foreground">({files.length})</span>
        </h3>
        {files.length === 0 ? (
          <p className="text-xs text-muted-foreground">No backups in the folder yet.</p>
        ) : (
          <ul className="max-h-72 divide-y divide-hairline overflow-y-auto rounded-lg border border-hairline">
            {files.map((f) => (
              <li key={f.name} className="flex items-center gap-3 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate" title={f.name}>
                  {when(() => formatDateTime(f.at))}
                </span>
                <span className="num text-muted-foreground">{formatBytes(f.bytes)}</span>
                <Button size="xs" variant="ghost" asChild>
                  <a href={`/api/backup/files/${encodeURIComponent(f.name)}`} download aria-label={`Download the backup from ${when(() => formatDateTime(f.at))}`}>
                    <Download />
                  </a>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-muted-foreground">
          {enabled
            ? "To restore one, download it and use Restore below with the nightly passphrase. For a copy that survives losing this server, copy the folder somewhere else now and then."
            : "Kept from when nightly backups were on. Each opens with the passphrase it was made with."}
        </p>
      </div>
    </>
  );
}

function OwnerPanel({ view, o, twoFactor }: { view: ScheduledBackupView; o: OwnerInfo; twoFactor: boolean }) {
  const [changing, setChanging] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [pending, start] = useTransition();
  const when = useWhen();
  const last = o.last;

  function backupNow() {
    start(async () => {
      const res = await callAction(() => runBackupNowAction());
      if (!res.ok) toast.error(res.error);
      else runToast(res.data, "Backup saved.");
    });
  }

  function turnOff() {
    start(async () => {
      const res = await callAction(() => deleteBackupScheduleAction());
      if (!res.ok) toast.error(res.error);
      else toast.success("Nightly backups are off. Saved backups stay in the folder.");
      setConfirmOff(false);
    });
  }

  if (!view.enabled) {
    return (
      <CardContent className="grid gap-4">
        <FolderLine folder={o.folder} />
        <PassphraseForm mode="on" twoFactor={twoFactor} />
        {o.files.length > 0 && <SavedFiles files={o.files} enabled={false} />}
      </CardContent>
    );
  }

  return (
    <CardContent className="grid gap-4">
      <div className="grid gap-1.5 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-inflow">On</span> · {describeSchedule(o.schedule, o.timeZone)} · keeps the last {o.keep.daily} days and
          one a week for {o.keep.weekly} weeks.
        </p>
        <p>
          {o.cronEnabled
            ? o.nextRun
              ? `Next backup ${when(() => formatTimeUntil(o.nextRun!))}.`
              : "The scheduler isn’t running in this process."
            : "Background jobs are off (CRON_ENABLED=false): only Back up now makes backups."}
        </p>
        {last && (
          <p className={cn("flex items-start gap-1.5", last.ok ? "text-foreground" : "text-outflow")}>
            {last.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-inflow" aria-hidden /> : <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {last.ok
                ? `Last backup ${when(() => formatRelativeTime(last.at))}${last.bytes !== null ? ` · ${formatBytes(last.bytes)}` : ""}${last.pruned ? ` · ${last.pruned} older removed` : ""}`
                : `Last attempt failed ${when(() => formatRelativeTime(last.at))}: ${last.error ?? "unknown error"}`}
            </span>
          </p>
        )}
        {last?.ok && !!last.unreadable?.length && (
          <p className="flex items-start gap-1.5 text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            This server’s key no longer opens {last.unreadable.join(", ")}. Enter them again: until then neither this server nor a restored backup
            can use them.
          </p>
        )}
        {view.stale && (
          <p className="flex items-start gap-1.5 text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {view.lastSuccessAt
              ? `The last good backup is from ${when(() => formatDateTime(view.lastSuccessAt!))}.`
              : `No backup has succeeded since nightly backups were turned on${view.setAt ? ` (${when(() => formatDateTime(view.setAt!))})` : ""}.`}
          </p>
        )}
      </div>

      <FolderLine folder={o.folder} />

      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmOff(true)} disabled={pending}>
          <PowerOff /> Turn off
        </Button>
        <Button size="sm" variant="outline" onClick={() => setChanging((c) => !c)} disabled={pending}>
          <KeyRound /> {changing ? "Keep passphrase" : "Change passphrase"}
        </Button>
        <Button size="sm" onClick={backupNow} disabled={pending || o.running}>
          {pending || o.running ? <Spinner /> : <Play />} Back up now
        </Button>
      </div>

      {changing && <PassphraseForm mode="change" twoFactor={twoFactor} onDone={() => setChanging(false)} />}

      <SavedFiles files={o.files} enabled />

      <AlertDialog open={confirmOff} onOpenChange={(v) => !pending && setConfirmOff(v)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off nightly backups?</AlertDialogTitle>
            <AlertDialogDescription>
              The server forgets the backup passphrase and stops making backups. Backups already saved stay in the folder, and they still open with the
              passphrase you set. Members are told.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={turnOff} disabled={pending}>
              {pending && <Spinner />} Turn off
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </CardContent>
  );
}

function PassphraseForm({ mode, twoFactor, onDone }: { mode: "on" | "change"; twoFactor: boolean; onDone?: () => void }) {
  const id = useId();
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, start] = useTransition();
  const short = pass.length < BACKUP_PASSPHRASE_MIN;
  const mismatch = confirm.length > 0 && confirm !== pass;

  function submit() {
    start(async () => {
      const res = await callAction(() => saveBackupScheduleAction({ passphrase: pass, password, code: twoFactor ? code : undefined }));
      if (!res.ok) return void toast.error(res.error);
      setPass("");
      setConfirm("");
      setPassword("");
      setCode("");
      if (res.data.run.ok) runToast(res.data.run, mode === "on" ? "Nightly backups are on. First backup saved." : "Passphrase changed. Backup saved with it.");
      else toast.error(`Nightly backups are on, but the first backup failed: ${res.data.run.error ?? "unknown error"}`);
      onDone?.();
    });
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-start gap-2 rounded-lg bg-muted/30 p-3 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-inflow" aria-hidden />
        <p>
          {mode === "on" ? "Backups open with this passphrase alone, on this server or a new one. " : "Backups made from now on use the new passphrase; older ones keep the old one. "}
          The server keeps it, encrypted with its APP_ENCRYPTION_KEY, so backups can run while nobody is signed in. Save a copy in your password
          manager: restoring needs it, and it can’t be shown again.{mode === "on" && " Members are told when you turn this on."}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-pass`}>{mode === "on" ? "Backup passphrase" : "New backup passphrase"}</Label>
          <Input
            id={`${id}-pass`}
            type="password"
            autoComplete="new-password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            aria-describedby={`${id}-pass-hint`}
            aria-invalid={passphraseTooShort(pass) || undefined}
          />
          <PassphraseHint id={`${id}-pass-hint`} pass={pass} />
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-confirm`}>Confirm passphrase</Label>
          <Input
            id={`${id}-confirm`}
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch || undefined}
          />
          {mismatch && <p className="text-[11px] text-outflow">The passphrases don’t match.</p>}
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-password`}>Your current password</Label>
          <Input id={`${id}-password`} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {twoFactor && (
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-code`}>Authenticator or recovery code</Label>
            <Input id={`${id}-code`} autoComplete="one-time-code" className="num" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <Button size="sm" onClick={submit} disabled={pending || short || confirm !== pass || !password || (twoFactor && code.trim().length < 6)}>
          {pending ? <Spinner /> : mode === "on" ? <CalendarClock /> : <KeyRound />}
          {mode === "on" ? "Turn on and back up now" : "Save new passphrase"}
        </Button>
      </div>
    </div>
  );
}
