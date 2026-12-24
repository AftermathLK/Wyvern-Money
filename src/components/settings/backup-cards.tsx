"use client";

import { AlertTriangle, ArchiveRestore, DatabaseBackup, Download, FileJson, ShieldCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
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
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PassphraseHint, passphraseTooShort } from "@/components/settings/passphrase-hint";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { BACKUP_EXTENSION, BACKUP_PASSPHRASE_MIN, MAX_BACKUP_BYTES, UNREADABLE_HEADER } from "@/lib/backup/constants";
import { OLD_BACKUP_EXTENSION } from "@/lib/legacy-names";
import { formatDateTime } from "@/lib/dates";

interface BackupSummary {
  householdName: string;
  createdAt: string;
  createdBy: string;
  members: { name: string; role: string }[];
  sameHousehold: boolean;
  olderVersion: boolean;
  unreadable: string[];
}

async function errorText(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (body?.error) return body.error;
  if (res.status === 413) {
    return "The upload was rejected as too large before it reached Wyvern Money. A reverse proxy in front of it may limit request size (nginx: client_max_body_size).";
  }
  return `The server answered ${res.status}. Check its log.`;
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function HouseholdBackupCard({ isOwner, ownerName, twoFactor }: { isOwner: boolean; ownerName: string | null; twoFactor: boolean }) {
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <DatabaseBackup className="size-4" /> Household backup
        </CardTitle>
        <CardDescription>
          {isOwner
            ? "One encrypted file with the whole household — every member, account, transaction, budget and setting."
            : `Only the household owner${ownerName ? `, ${ownerName},` : ""} can make or restore a whole-household backup. Your own data is one click away below.`}
        </CardDescription>
      </CardHeader>
      {isOwner && (
        <CardContent className="grid gap-5">
          <MakeBackup twoFactor={twoFactor} />
          <Separator className="bg-hairline" />
          <RestoreBackup twoFactor={twoFactor} />
        </CardContent>
      )}
    </Card>
  );
}

function MakeBackup({ twoFactor }: { twoFactor: boolean }) {
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const codeMissing = twoFactor && code.trim().length < 6;
  const [busy, setBusy] = useState(false);
  const short = pass.length < BACKUP_PASSPHRASE_MIN;
  const mismatch = confirm.length > 0 && confirm !== pass;

  async function download() {
    setBusy(true);
    try {
      const res = await fetch("/api/backup/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: pass, password, code: twoFactor ? code : undefined }),
      });
      if (!res.ok) return void toast.error(await errorText(res));
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `wyvern-money-backup${BACKUP_EXTENSION}`;
      saveBlob(await res.blob(), name);
      toast.success("Backup downloaded. Keep the passphrase somewhere safe — it isn’t stored anywhere.");
      const unreadable = res.headers.get(UNREADABLE_HEADER);
      if (unreadable) {
        const what = (JSON.parse(decodeURIComponent(unreadable)) as string[]).join(", ");
        toast.warning(`This server’s key no longer opens ${what}. The backup has them as they are: enter them again here, then make a new one.`, { duration: 20_000 });
      }
      setPass("");
      setConfirm("");
      setPassword("");
      setCode("");
    } catch {
      toast.error("The backup couldn’t be downloaded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-start gap-2 rounded-lg bg-muted/30 p-3 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-inflow" aria-hidden />
        <p>
          Locked with a passphrase you choose — nothing else is needed to restore it, on this server or a new one. Anyone with the file{" "}
          <em>and</em> the passphrase can read the whole household, members’ personal accounts included, so keep the two apart. Members are
          notified when a backup is made.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="bk-pass">Passphrase</Label>
          <Input
            id="bk-pass"
            type="password"
            autoComplete="new-password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            aria-describedby="bk-pass-hint"
            aria-invalid={passphraseTooShort(pass) || undefined}
          />
          <PassphraseHint id="bk-pass-hint" pass={pass} />
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="bk-confirm">Confirm passphrase</Label>
          <Input
            id="bk-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch || undefined}
          />
          {mismatch && <p className="text-[11px] text-outflow">The passphrases don’t match.</p>}
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="bk-password">Your current password</Label>
          <Input id="bk-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {twoFactor && (
          <div className="grid content-start gap-1.5">
            <Label htmlFor="bk-code">Authenticator or recovery code</Label>
            <Input id="bk-code" autoComplete="one-time-code" className="num" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <Button size="sm" onClick={download} disabled={busy || short || confirm !== pass || !password || codeMissing}>
          {busy ? <Spinner /> : <Download />} Download backup
        </Button>
      </div>
    </div>
  );
}

function RestoreBackup({ twoFactor }: { twoFactor: boolean }) {
  const fileId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState("");
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [restoring, setRestoring] = useState(false);

  function reset() {
    setSummary(null);
    setPassword("");
    setCode("");
    setTyped("");
  }

  function form(mode: "inspect" | "restore") {
    const fd = new FormData();
    fd.set("mode", mode);
    fd.set("file", file!);
    fd.set("passphrase", pass);
    if (mode === "restore") {
      fd.set("password", password);
      if (twoFactor) fd.set("code", code);
      fd.set("confirm", typed);
    }
    return fd;
  }

  async function check() {
    if (!file) return;
    setChecking(true);
    try {
      const res = await fetch("/api/backup/restore", { method: "POST", body: form("inspect") });
      if (!res.ok) return void toast.error(await errorText(res));
      setSummary(((await res.json()) as { summary: BackupSummary }).summary);
    } catch {
      toast.error("The backup couldn’t be checked.");
    } finally {
      setChecking(false);
    }
  }

  async function restore() {
    setRestoring(true);
    try {
      const res = await fetch("/api/backup/restore", { method: "POST", body: form("restore") });
      if (!res.ok) return void toast.error(await errorText(res));
      // Every session of the household ended with the restore: a full load drops all client state.
      window.location.replace(new URL("/login?restored=1", window.location.origin));
    } catch {
      toast.error("The restore couldn’t be completed.");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <ArchiveRestore className="size-4" /> Restore
        </h3>
        <p className="text-xs text-muted-foreground">Replaces this household with the backup’s. Check the file first — nothing changes until you confirm.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={fileId}>Backup file</Label>
          <Input
            ref={input}
            id={fileId}
            type="file"
            accept={`${BACKUP_EXTENSION},${OLD_BACKUP_EXTENSION},application/octet-stream`}
            className="text-xs file:text-xs"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              if (f && f.size > MAX_BACKUP_BYTES) {
                toast.error("That file is larger than any backup this server accepts.");
                if (input.current) input.current.value = "";
                return;
              }
              setFile(f);
              reset();
            }}
          />
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="rs-pass">Backup passphrase</Label>
          <Input
            id="rs-pass"
            type="password"
            autoComplete="off"
            value={pass}
            onChange={(e) => {
              setPass(e.target.value);
              reset();
            }}
          />
        </div>
      </div>

      {summary && (
        <div className="grid gap-2 rounded-lg border border-hairline p-3 text-sm">
          <p>
            <span className="font-medium">{summary.householdName}</span>
            <span className="text-muted-foreground">
              {" "}
              · made {formatDateTime(summary.createdAt)} by {summary.createdBy}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">Members: {summary.members.map((m) => `${m.name} (${m.role})`).join(", ")}</p>
          {!summary.sameHousehold && (
            <p className="flex items-start gap-1.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> This backup is from a different household. Restoring replaces this one — its
              members and data — entirely.
            </p>
          )}
          {summary.unreadable.length > 0 && (
            <p className="flex items-start gap-1.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> The server that made it couldn’t read {summary.unreadable.join(", ")}: they need
              entering again after a restore. Everything else is in it.
            </p>
          )}
          {summary.olderVersion && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> Made by an older version of Wyvern Money: anything added since gets its default.
            </p>
          )}
        </div>
      )}

      <div className="flex justify-end gap-2">
        {!summary ? (
          <Button size="sm" variant="outline" onClick={check} disabled={checking || !file || !pass}>
            {checking && <Spinner />} Check backup
          </Button>
        ) : (
          <Button size="sm" variant="destructive" onClick={() => setOpen(true)}>
            Restore this backup…
          </Button>
        )}
      </div>

      <AlertDialog open={open} onOpenChange={(o) => !restoring && setOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace the household with this backup?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything added or changed since {summary ? formatDateTime(summary.createdAt) : "the backup"} is lost, for every member. Everyone is
              signed out and signs in with the passwords they had then.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="rs-password">Your current password</Label>
              <Input id="rs-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            {twoFactor && (
              <div className="grid gap-1.5">
                <Label htmlFor="rs-code">Authenticator or recovery code</Label>
                <Input id="rs-code" autoComplete="one-time-code" className="num" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="rs-confirm">
                Type <span className="font-mono">RESTORE</span> to confirm
              </Label>
              <Input id="rs-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>Cancel</AlertDialogCancel>
            <Button variant="destructive" onClick={restore} disabled={restoring || !password || typed !== "RESTORE" || (twoFactor && code.trim().length < 6)}>
              {restoring && <Spinner />} Replace household
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function ExportMyDataCard() {
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileJson className="size-4" /> Export my data
        </CardTitle>
        <CardDescription>
          A readable JSON copy of everything you can see: your accounts and the shared ones, with transactions, balance history, holdings, budgets,
          recurring bills, rules and merchant memory. Other members’ personal accounts are never included.
        </CardDescription>
      </CardHeader>
      <CardFooter className="justify-end">
        <Button size="sm" variant="outline" asChild>
          <a href="/api/export/me" download>
            <Download /> Download JSON
          </a>
        </Button>
      </CardFooter>
    </Card>
  );
}
