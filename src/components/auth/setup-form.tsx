"use client";

import { AlertCircle, Sparkles } from "lucide-react";
import { useActionState, useSyncExternalStore } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FieldError, invalidField } from "@/components/auth/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { setupHouseholdAction } from "@/lib/actions/auth";
import type { FormState } from "@/lib/actions/result";
import { formAction } from "@/lib/call-action";
import { HOUSEHOLD_CURRENCIES } from "@/lib/currencies";

const subscribe = () => () => {};
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";


const submit = formAction(setupHouseholdAction, ["householdName", "displayName", "email", "currency"]);

export function SetupForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(submit, {});
  const timezone = useSyncExternalStore(subscribe, browserTimezone, () => "UTC");
  const fe = state.fieldErrors ?? {};
  const wrong = (name: string) => invalidField(name, fe[name]);

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4 text-networth" /> Welcome — let’s set up
        </CardTitle>
        <CardDescription>Create your household and its owner account. You can invite your partner afterwards.</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="timezone" value={timezone} />
          {state.error && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-2">
            <Label htmlFor="householdName">Household name</Label>
            <Input {...wrong("householdName")} id="householdName" name="householdName" placeholder="The Rivera household" required defaultValue={state.values?.householdName} />
            <FieldError name="householdName" errors={fe.householdName} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="displayName">Your name</Label>
            <Input {...wrong("displayName")} id="displayName" name="displayName" autoComplete="name" required defaultValue={state.values?.displayName} />
            <FieldError name="displayName" errors={fe.displayName} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="email">Email</Label>
            <Input {...wrong("email")} id="email" name="email" type="email" autoComplete="username" required defaultValue={state.values?.email} />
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
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="currency">Currency</Label>
              <Select key={state.values?.currency} name="currency" defaultValue={state.values?.currency || "USD"}>
                <SelectTrigger id="currency" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {HOUSEHOLD_CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label>Timezone</Label>
              <div className="flex h-8 items-center truncate rounded-lg border border-input px-2.5 text-sm text-muted-foreground" suppressHydrationWarning>
                {timezone}
              </div>
            </div>
          </div>
          <Button type="submit" disabled={pending} className="mt-1 h-9">
            {pending && <Spinner />} Create household
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
