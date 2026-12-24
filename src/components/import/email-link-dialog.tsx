"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { removeEmailLinkAction, saveEmailLinkAction } from "@/lib/actions/email";
import { callAction } from "@/lib/call-action";
import type { EmailLinkView } from "@/lib/data/email";

/** Mail services that still allow an app password over IMAP (Outlook.com no longer does). */
const SERVICES = [
  { id: "gmail", label: "Gmail", host: "imap.gmail.com", hint: "Google Account → Security → 2-Step Verification → App passwords." },
  { id: "icloud", label: "iCloud Mail", host: "imap.mail.me.com", hint: "account.apple.com → Sign-In and Security → App-Specific Passwords." },
  { id: "fastmail", label: "Fastmail", host: "imap.fastmail.com", hint: "Settings → Privacy & Security → App passwords, with IMAP access." },
  { id: "yahoo", label: "Yahoo Mail", host: "imap.mail.yahoo.com", hint: "Account Info → Account Security → Generate app password." },
  { id: "other", label: "Another server", host: "", hint: "Your mail server's IMAP name; port 993 (TLS) or 143 (STARTTLS)." },
] as const;

const serviceOf = (host: string) => SERVICES.find((s) => s.host && s.host === host)?.id ?? (host ? "other" : "gmail");

export function EmailLinkDialog({ link, onClose }: { link: EmailLinkView | null; onClose: () => void }) {
  const router = useRouter();
  const [service, setService] = useState<string>(serviceOf(link?.host ?? ""));
  const [host, setHost] = useState(link?.host ?? "imap.gmail.com");
  const [port, setPort] = useState(String(link?.port ?? 993));
  const [username, setUsername] = useState(link?.username ?? "");
  const [password, setPassword] = useState("");
  const [mailbox, setMailbox] = useState(link?.mailbox ?? "INBOX");
  const [pending, startTransition] = useTransition();
  const chosen = SERVICES.find((s) => s.id === service) ?? SERVICES[0];

  function pick(id: string) {
    setService(id);
    const s = SERVICES.find((x) => x.id === id);
    if (s?.host) {
      setHost(s.host);
      setPort("993");
    }
  }

  function save() {
    startTransition(async () => {
      const res = await callAction(() => saveEmailLinkAction({ host, port: Number(port), username, password: password || undefined, mailbox }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(link ? "Inbox settings saved." : `Signed in to ${res.data.username}. It's read every 15 minutes.`);
      router.refresh();
      onClose();
    });
  }

  function unlink() {
    startTransition(async () => {
      const res = await callAction(() => removeEmailLinkAction());
      if (!res.ok) return void toast.error(res.error);
      toast.success("Inbox unlinked. What was recorded from it stays.");
      router.refresh();
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Alerts inbox</DialogTitle>
          <DialogDescription>
            A mailbox that only receives your bank alerts, forwarded from your own. Wyvern Money signs in read-only: it never
            sends, deletes or marks anything, and the emails themselves aren&apos;t kept.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="em-service">Mail service</Label>
              <Select value={service} onValueChange={pick}>
                <SelectTrigger id="em-service" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SERVICES.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="em-port">Port</Label>
              <Select value={port} onValueChange={setPort}>
                <SelectTrigger id="em-port" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="993">993 (TLS)</SelectItem>
                  <SelectItem value="143">143 (STARTTLS)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {service === "other" && (
            <div className="grid gap-1.5">
              <Label htmlFor="em-host">Server</Label>
              <Input id="em-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.example.com" autoComplete="off" />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="em-user">Inbox address</Label>
            <Input
              id="em-user"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="you.bankalerts@gmail.com"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="em-pass">App password</Label>
            <Input
              id="em-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={link ? "Saved: leave empty to keep it" : "Not the account's own password"}
              autoComplete="new-password"
            />
            <p className="text-[11px] text-muted-foreground">{chosen.hint}</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="em-box">Folder</Label>
            <Input id="em-box" value={mailbox} onChange={(e) => setMailbox(e.target.value)} placeholder="INBOX" autoComplete="off" />
          </div>
        </div>
        <DialogFooter className="gap-2">
          {link && (
            <Button variant="ghost" onClick={unlink} disabled={pending} className="sm:mr-auto">
              Unlink
            </Button>
          )}
          <Button onClick={save} disabled={pending || !host.trim() || !username.trim() || (!link && !password.trim())}>
            {pending && <Spinner />} {pending ? "Signing in…" : link ? "Save" : "Sign in and save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
