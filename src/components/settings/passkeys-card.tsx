"use client";

import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { Cloud, Fingerprint, KeyRound, Pencil, Trash2 } from "lucide-react";
import { useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { noSubscription, passkeyPromptError } from "@/components/auth/passkey-messages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { beginPasskeyAddAction, finishPasskeyAddAction, removePasskeyAction, renamePasskeyAction } from "@/lib/actions/passkeys";
import { PASSKEY_NAME_MAX, PASSKEYS_MAX, suggestedPasskeyName } from "@/lib/auth/passkey-rules";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { PasskeyView } from "@/lib/data/settings";
import { formatRelativeTime } from "@/lib/dates";

type Stage = { kind: "idle" } | { kind: "add" } | { kind: "rename"; id: string } | { kind: "remove"; id: string };

const where = () => (window.isSecureContext && browserSupportsWebAuthn() ? window.location.hostname : "");

/** Sign in with a fingerprint, face or device PIN: the person's own passkeys, added with their password. */
export function PasskeysCard({ passkeys, hasPassword, twoFactor }: { passkeys: PasskeyView[]; hasPassword: boolean; twoFactor: boolean }) {
  // The host passkeys would be made for here; "" where browsers don't allow them, null before hydration.
  const host = useSyncExternalStore(noSubscription, where, () => null);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [pending, startTransition] = useTransition();
  const full = passkeys.length >= PASSKEYS_MAX;

  function reset() {
    setStage({ kind: "idle" });
    setPassword("");
    setCode("");
    setName("");
  }

  function startAdd() {
    setName(suggestedPasskeyName(navigator.userAgent));
    setStage({ kind: "add" });
  }

  function add() {
    startTransition(async () => {
      const begin = await callAction(() => beginPasskeyAddAction({ password, code: twoFactor ? code : undefined }), NO_ANSWER_READ);
      if (!begin.ok) return void toast.error(begin.error);
      setPassword("");
      setCode("");
      let response: unknown;
      try {
        response = await startRegistration({ optionsJSON: begin.data });
      } catch (err) {
        return void toast.error(passkeyPromptError(err, true));
      }
      const done = await callAction(() => finishPasskeyAddAction({ response, name }));
      if (!done.ok) return void toast.error(done.error);
      toast.success("Passkey added. Use it next time you sign in on this address.");
      reset();
    });
  }

  function rename(id: string) {
    startTransition(async () => {
      const res = await callAction(() => renamePasskeyAction({ id, name }));
      if (!res.ok) return void toast.error(res.error);
      reset();
    });
  }

  function remove(id: string) {
    startTransition(async () => {
      const res = await callAction(() => removePasskeyAction(id));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Passkey removed.");
      reset();
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Fingerprint className="size-4" /> Passkeys
        </CardTitle>
        <CardDescription>
          Sign in with your fingerprint, face or device PIN instead of your password and code. A passkey works only on the
          address it was added on, and only a secure (https) one; your password stays as the backup.
        </CardDescription>
      </CardHeader>
      {passkeys.length > 0 && (
        <CardContent className="p-0">
          <ul className="divide-y divide-hairline border-y border-hairline">
            {passkeys.map((p) => (
              <li key={p.id} className="grid gap-2 px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="truncate">{p.name}</span>
                      {p.backedUp && (
                        <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px] text-muted-foreground" title="Synced to your other devices">
                          <Cloud className="size-2.5" /> Synced
                        </Badge>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                      {p.rpId === host ? "This address" : p.rpId} · added {formatRelativeTime(p.createdAt)} ·{" "}
                      {p.lastUsedAt ? `used ${formatRelativeTime(p.lastUsedAt)}` : "not used yet"}
                    </div>
                  </div>
                  {stage.kind === "idle" && (
                    <div className="flex shrink-0 gap-1">
                      <Button size="icon-xs" variant="ghost" aria-label={`Rename ${p.name}`} onClick={() => (setName(p.name), setStage({ kind: "rename", id: p.id }))}>
                        <Pencil />
                      </Button>
                      <Button size="icon-xs" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => setStage({ kind: "remove", id: p.id })}>
                        <Trash2 />
                      </Button>
                    </div>
                  )}
                </div>
                {stage.kind === "rename" && stage.id === p.id && (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      rename(p.id);
                    }}
                  >
                    <Input aria-label="Passkey name" value={name} maxLength={PASSKEY_NAME_MAX} onChange={(e) => setName(e.target.value)} className="h-8" autoFocus />
                    <Button size="sm" type="submit" disabled={pending || !name.trim()}>
                      {pending && <Spinner />} Save
                    </Button>
                    <Button size="sm" type="button" variant="ghost" onClick={reset}>
                      Cancel
                    </Button>
                  </form>
                )}
                {stage.kind === "remove" && stage.id === p.id && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="flex-1">Remove “{p.name}”? It will no longer sign in.</span>
                    <Button size="sm" variant="destructive" disabled={pending} onClick={() => remove(p.id)}>
                      {pending && <Spinner />} Remove
                    </Button>
                    <Button size="sm" variant="ghost" onClick={reset}>
                      Cancel
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </CardContent>
      )}
      {stage.kind === "add" && (
        <CardContent>
          <form
            className="grid gap-3 sm:max-w-sm"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <p className="text-sm text-muted-foreground">
              A passkey signs in by itself, so confirm it&apos;s you with your password{twoFactor ? " and a current authenticator (or recovery) code" : ""}. Your device
              then asks for your fingerprint, face or PIN.
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="pk-name">Name</Label>
              <Input id="pk-name" value={name} maxLength={PASSKEY_NAME_MAX} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pk-pw">Password</Label>
              <Input id="pk-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            </div>
            {twoFactor && (
              <div className="grid gap-1.5">
                <Label htmlFor="pk-code">Code</Label>
                <Input id="pk-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="num" />
              </div>
            )}
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={pending || !password || !name.trim() || (twoFactor && code.trim().length < 6)}>
                {pending && <Spinner />} Continue
              </Button>
              <Button size="sm" type="button" variant="ghost" onClick={reset}>
                Cancel
              </Button>
            </div>
          </form>
        </CardContent>
      )}
      {stage.kind === "idle" && (
        <CardFooter className="flex-wrap justify-end gap-x-3 gap-y-2 border-t border-hairline pt-4">
          {!hasPassword ? (
            <p className="mr-auto text-xs text-muted-foreground">Your account signs in through single sign-on, with no password here to confirm a passkey.</p>
          ) : host === "" ? (
            <p className="mr-auto text-xs text-muted-foreground">To add one, open Wyvern Money at its secure (https) address.</p>
          ) : full ? (
            <p className="mr-auto text-xs text-muted-foreground">
              <span className="num">{PASSKEYS_MAX}</span> passkeys is the most one person may keep.
            </p>
          ) : null}
          <Button size="sm" onClick={startAdd} disabled={!hasPassword || !host || full}>
            <Fingerprint /> Add a passkey
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
