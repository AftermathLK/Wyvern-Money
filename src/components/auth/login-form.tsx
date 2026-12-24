"use client";

import { AlertCircle, ArchiveRestore, FlaskConical, LogIn } from "lucide-react";
import { useActionState, useRef } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { loginAction } from "@/lib/actions/auth";
import type { FormState } from "@/lib/actions/result";
import { formAction } from "@/lib/call-action";
import { PasskeySignIn } from "./passkey-sign-in";

const submit = formAction(loginAction, ["email"]);

export function LoginForm({
  next,
  notice,
  demo,
}: {
  next?: string;
  /** Shown above the form, e.g. after a household restore signed everyone out. */
  notice?: string;
  demo: { password: string; users: { email: string; name: string }[] } | null;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(submit, {});
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  function fillDemo(email: string) {
    if (!demo || !emailRef.current || !passwordRef.current) return;
    emailRef.current.value = email;
    passwordRef.current.value = demo.password;
    passwordRef.current.focus();
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Use your household account.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={action} className="flex flex-col gap-4">
            {next && <input type="hidden" name="next" value={next} />}
            {notice && !state.error && (
              <Alert>
                <ArchiveRestore />
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            )}
            {state.error && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{state.error}</AlertDescription>
              </Alert>
            )}
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                ref={emailRef}
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                inputMode="email"
                required
                autoFocus
                defaultValue={state.values?.email ?? ""}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input ref={passwordRef} id="password" name="password" type="password" autoComplete="current-password" required />
            </div>
            <Button type="submit" disabled={pending} className="mt-1 h-9">
              {pending ? <Spinner /> : <LogIn />} Sign in
            </Button>
          </form>
          <div className="mt-4">
            <PasskeySignIn next={next} />
          </div>
        </CardContent>
      </Card>

      {demo && (
        <Card size="sm" className="border-warning/30 bg-warning-muted/40">
          <CardContent className="flex flex-col gap-2 text-sm">
            <div className="flex items-center gap-2 font-medium text-warning">
              <FlaskConical className="size-4" /> Demo Mode
            </div>
            <p className="text-muted-foreground">
              Synthetic two-partner household. Password <code className="num rounded bg-muted px-1">{demo.password}</code>
            </p>
            <div className="flex flex-wrap gap-2">
              {demo.users.map((u) => (
                <Button key={u.email} type="button" size="sm" variant="outline" onClick={() => fillDemo(u.email)}>
                  {u.name}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
