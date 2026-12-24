"use client";

import { AlertCircle, UserPlus } from "lucide-react";
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FieldError, invalidField } from "@/components/auth/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { acceptInviteAction } from "@/lib/actions/invites";
import type { FormState } from "@/lib/actions/result";
import { formAction } from "@/lib/call-action";
import { formatRelativeTime } from "@/lib/dates";


const submit = formAction(acceptInviteAction, ["displayName", "email"]);

export function InviteForm({
  token,
  householdName,
  inviter,
  role,
  email,
  expiresAt,
}: {
  token: string;
  householdName: string;
  inviter: string | null;
  role: string;
  email: string | null;
  expiresAt: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(submit, {});
  const fe = state.fieldErrors ?? {};
  const wrong = (name: string) => invalidField(name, fe[name]);
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserPlus className="size-4 text-networth" /> Join {householdName}
        </CardTitle>
        <CardDescription>
          {inviter ? `${inviter} invited you` : "You were invited"} as {role === "admin" ? "an admin" : "a member"}. Your personal accounts stay
          private; you’ll see accounts others choose to share. Link expires <span suppressHydrationWarning>{formatRelativeTime(expiresAt)}</span>.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          {state.error && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-2">
            <Label htmlFor="displayName">Your name</Label>
            <Input {...wrong("displayName")} id="displayName" name="displayName" autoComplete="name" required maxLength={60} defaultValue={state.values?.displayName} />
            <FieldError name="displayName" errors={fe.displayName} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="email">Email</Label>
            <Input {...wrong("email")}
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              required
              readOnly={!!email}
              defaultValue={email ?? state.values?.email}
              className={email ? "text-muted-foreground" : undefined}
            />
            {email && <p className="text-xs text-muted-foreground">This invite is for this address.</p>}
            <FieldError name="email" errors={fe.email} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input {...wrong("password")} id="password" name="password" type="password" autoComplete="new-password" required minLength={12} />
            <p className="text-xs text-muted-foreground">At least 12 characters using 3 of: lowercase, uppercase, digits, symbols.</p>
            <FieldError name="password" errors={fe.password} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="confirmPassword">Confirm password</Label>
            <Input {...wrong("confirmPassword")} id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" required />
            <FieldError name="confirmPassword" errors={fe.confirmPassword} />
          </div>
          <Button type="submit" disabled={pending} className="mt-1 h-9">
            {pending && <Spinner />} Create account &amp; join
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
