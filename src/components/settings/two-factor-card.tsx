"use client";

import { Copy, Download, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  beginTotpSetupAction,
  confirmTotpSetupAction,
  disableTotpAction,
  regenerateRecoveryCodesAction,
} from "@/lib/actions/security";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { copyText } from "@/lib/copy-text";

type Stage =
  | { kind: "idle" }
  | { kind: "password" }
  | { kind: "setup"; qrDataUrl: string; secret: string }
  | { kind: "codes"; codes: string[] }
  | { kind: "reauth"; purpose: "disable" | "regenerate" };

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  return (
    <div className="grid gap-3">
      <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-muted/40 p-3 text-sm">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <span>
          Save these recovery codes somewhere safe. Each works once if you lose your authenticator. They won’t be shown
          again.
        </span>
      </div>
      <ol className="num grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-hairline bg-surface p-3 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={async () => ((await copyText(text)) ? toast.success("Copied.") : toast.error("Couldn't copy here: download them, or select them and copy by hand."))}
        >
          <Copy /> Copy
        </Button>
        <Button size="sm" variant="outline" asChild>
          <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(`Wyvern Money recovery codes\n\n${text}\n`)}`} download="wyvern-money-recovery-codes.txt">
            <Download /> Download
          </a>
        </Button>
        <Button size="sm" className="ml-auto" onClick={onDone}>
          I’ve saved them
        </Button>
      </div>
    </div>
  );
}

/** TOTP 2FA: QR enrollment, confirmation, recovery codes, disable/regenerate with re-auth. */
export function TwoFactorCard({ enabled, recoveryRemaining }: { enabled: boolean; recoveryRemaining: number }) {
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [pending, startTransition] = useTransition();

  function cancel() {
    setPassword("");
    setCode("");
    setStage({ kind: "idle" });
  }

  function begin() {
    startTransition(async () => {
      const res = await callAction(() => beginTotpSetupAction({ password }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      setPassword("");
      setCode("");
      setStage({ kind: "setup", qrDataUrl: res.data.qrDataUrl, secret: res.data.secret });
    });
  }

  function confirm() {
    startTransition(async () => {
      const res = await callAction(() => confirmTotpSetupAction(code));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Two-factor authentication enabled. Your other devices were signed out.");
      setStage({ kind: "codes", codes: res.data.recoveryCodes });
    });
  }

  function reauth(purpose: "disable" | "regenerate") {
    startTransition(async () => {
      const input = { password, code };
      if (purpose === "disable") {
        const res = await callAction(() => disableTotpAction(input));
        if (!res.ok) return void toast.error(res.error);
        toast.success("Two-factor authentication disabled. Your other devices were signed out.");
        setStage({ kind: "idle" });
      } else {
        const res = await callAction(() => regenerateRecoveryCodesAction(input));
        if (!res.ok) return void toast.error(res.error);
        setStage({ kind: "codes", codes: res.data.recoveryCodes });
      }
      setPassword("");
      setCode("");
    });
  }

  return (
    <Card className="border-hairline" id="security">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4" /> Two-factor authentication
          {enabled ? (
            <Badge variant="outline" className="border-inflow/30 text-inflow">
              On
            </Badge>
          ) : (
            <Badge variant="outline" className="border-warning/40 text-warning">
              Off
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Authenticator-app codes (TOTP). {enabled && <span className="num">{recoveryRemaining} recovery codes left.</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {stage.kind === "password" && (
          <form
            className="grid gap-3 sm:max-w-sm"
            onSubmit={(e) => {
              e.preventDefault();
              begin();
            }}
          >
            <p className="text-sm text-muted-foreground">Confirm with your password first. Your other devices are signed out once 2FA is on.</p>
            <div className="grid gap-1.5">
              <Label htmlFor="setup-pw">Password</Label>
              <Input id="setup-pw" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={pending || !password}>
                {pending && <Spinner />} Continue
              </Button>
              <Button size="sm" type="button" variant="ghost" onClick={cancel}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        {stage.kind === "setup" && (
          <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element -- data: URL QR code */}
            <img src={stage.qrDataUrl} alt="Authenticator QR code" className="size-44 rounded-lg bg-white p-2" />
            <div className="grid content-start gap-3 text-sm">
              <p>Scan with 1Password, Bitwarden, Google Authenticator or similar, then enter the 6-digit code.</p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Can’t scan? Enter the key manually</summary>
                <code className="mt-1 block font-mono break-all text-foreground">{stage.secret}</code>
              </details>
              <InputOTP maxLength={6} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code">
                <InputOTPGroup>
                  {Array.from({ length: 6 }, (_, i) => (
                    <InputOTPSlot key={i} index={i} className="num" />
                  ))}
                </InputOTPGroup>
              </InputOTP>
              <div className="flex gap-2">
                <Button size="sm" onClick={confirm} disabled={pending || code.length !== 6}>
                  {pending && <Spinner />} Verify &amp; enable
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setStage({ kind: "idle" })}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}
        {stage.kind === "codes" && <RecoveryCodes codes={stage.codes} onDone={() => setStage({ kind: "idle" })} />}
        {stage.kind === "reauth" && (
          <div className="grid gap-3 sm:max-w-sm">
            <p className="text-sm text-muted-foreground">
              Confirm with your password and a current authenticator (or recovery) code.
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="re-pw">Password</Label>
              <Input id="re-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="re-code">Code</Label>
              <Input id="re-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="num" />
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant={stage.purpose === "disable" ? "destructive" : "default"}
                disabled={pending || !password || code.trim().length < 6}
                onClick={() => reauth(stage.purpose)}
              >
                {pending && <Spinner />} {stage.purpose === "disable" ? "Disable 2FA" : "Generate new codes"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setStage({ kind: "idle" })}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </CardContent>
      {stage.kind === "idle" && (
        <CardFooter className="justify-end gap-2 border-t border-hairline pt-4">
          {enabled ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setStage({ kind: "reauth", purpose: "regenerate" })}>
                New recovery codes
              </Button>
              <Button size="sm" variant="destructive" onClick={() => setStage({ kind: "reauth", purpose: "disable" })}>
                Disable
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => setStage({ kind: "password" })}>
              Set up 2FA
            </Button>
          )}
        </CardFooter>
      )}
    </Card>
  );
}
