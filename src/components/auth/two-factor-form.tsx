"use client";

import { AlertCircle, KeyRound, ShieldCheck } from "lucide-react";
import { useActionState, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { cancelTwoFactorAction, verifyTwoFactorAction } from "@/lib/actions/auth";
import type { FormState } from "@/lib/actions/result";
import { formAction } from "@/lib/call-action";

const submit = formAction(verifyTwoFactorAction, []);

export function TwoFactorForm({ next, email }: { next?: string; email: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(submit, {});
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-networth" /> Two-factor verification
        </CardTitle>
        <CardDescription>
          {mode === "totp" ? "Enter the 6-digit code from your authenticator app" : "Enter one of your recovery codes"} for{" "}
          <span className="text-foreground">{email}</span>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form ref={formRef} action={action} className="flex flex-col gap-4">
          <input type="hidden" name="mode" value={mode} />
          {next && <input type="hidden" name="next" value={next} />}
          {state.error && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          )}
          {mode === "totp" ? (
            <div className="flex justify-center">
              <InputOTP
                maxLength={6}
                name="code"
                value={code}
                onChange={setCode}
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="^[0-9]*$"
                onComplete={() => formRef.current?.requestSubmit()}
              >
                <InputOTPGroup>
                  {Array.from({ length: 6 }, (_, i) => (
                    <InputOTPSlot key={i} index={i} className="num size-10 text-base" />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </div>
          ) : (
            <div className="grid gap-2">
              <Label htmlFor="recovery">Recovery code</Label>
              <Input id="recovery" name="code" autoComplete="off" placeholder="XXXX-XXXX-XX" autoFocus className="num uppercase" />
            </div>
          )}
          <Button type="submit" disabled={pending || (mode === "totp" && code.length !== 6)} className="h-9">
            {pending ? <Spinner /> : <ShieldCheck />} Verify
          </Button>
        </form>
        <div className="flex items-center justify-between text-sm">
          <Button
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => {
              setMode(mode === "totp" ? "recovery" : "totp");
              setCode("");
            }}
          >
            <KeyRound /> {mode === "totp" ? "Use a recovery code" : "Use authenticator app"}
          </Button>
          <form action={cancelTwoFactorAction}>
            <Button variant="ghost" size="sm" type="submit">
              Cancel
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}
