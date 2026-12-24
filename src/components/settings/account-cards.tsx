"use client";

import { KeyRound, LogOut, Monitor, Smartphone, UserRound } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  changePasswordAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
  updateProfileAction,
} from "@/lib/actions/security";
import { callAction } from "@/lib/call-action";
import type { SessionView } from "@/lib/data/settings";
import { formatRelativeTime } from "@/lib/dates";
import { deviceLabel } from "@/lib/device";

export function ProfileCard({ displayName, email }: { displayName: string; email: string }) {
  const [name, setName] = useState(displayName);
  const [pending, startTransition] = useTransition();
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserRound className="size-4" /> Profile
        </CardTitle>
        <CardDescription>{email}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        <Label htmlFor="displayName">Display name</Label>
        <Input id="displayName" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      </CardContent>
      <CardFooter className="justify-end border-t border-hairline pt-4">
        <Button
          size="sm"
          disabled={pending || !name.trim() || name.trim() === displayName}
          onClick={() =>
            startTransition(async () => {
              const res = await callAction(() => updateProfileAction({ displayName: name }));
              if (res.ok) toast.success("Profile updated.");
              else toast.error(res.error);
            })
          }
        >
          {pending && <Spinner />} Save
        </Button>
      </CardFooter>
    </Card>
  );
}

export function PasswordCard({ twoFactor }: { twoFactor: boolean }) {
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "", code: "" });
  const [pending, startTransition] = useTransition();
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-4" /> Password
        </CardTitle>
        <CardDescription>Changing it signs out your other devices.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="pw-current">Current password</Label>
          <Input id="pw-current" type="password" autoComplete="current-password" value={form.currentPassword} onChange={set("currentPassword")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pw-new">New password</Label>
          <Input id="pw-new" type="password" autoComplete="new-password" value={form.newPassword} onChange={set("newPassword")} />
          <p className="text-[11px] text-muted-foreground">12+ characters using 3 of: lowercase, uppercase, digits, symbols.</p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pw-confirm">Confirm new password</Label>
          <Input id="pw-confirm" type="password" autoComplete="new-password" value={form.confirmPassword} onChange={set("confirmPassword")} />
        </div>
        {twoFactor && (
          <div className="grid gap-1.5">
            <Label htmlFor="pw-code">Authenticator or recovery code</Label>
            <Input id="pw-code" autoComplete="one-time-code" className="num" value={form.code} onChange={set("code")} />
          </div>
        )}
      </CardContent>
      <CardFooter className="justify-end border-t border-hairline pt-4">
        <Button
          size="sm"
          disabled={pending || !form.currentPassword || !form.newPassword || (twoFactor && form.code.trim().length < 6)}
          onClick={() =>
            startTransition(async () => {
              const res = await callAction(() => changePasswordAction({ ...form, code: twoFactor ? form.code : undefined }));
              if (res.ok) {
                toast.success("Password changed. Other sessions were signed out and AI access tokens revoked.");
                setForm({ currentPassword: "", newPassword: "", confirmPassword: "", code: "" });
              } else toast.error(res.error);
            })
          }
        >
          {pending && <Spinner />} Change password
        </Button>
      </CardFooter>
    </Card>
  );
}

export function SessionsCard({ sessions }: { sessions: SessionView[] }) {
  const [pending, startTransition] = useTransition();
  const others = sessions.filter((s) => !s.current).length;
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Monitor className="size-4" /> Active sessions
        </CardTitle>
        <CardDescription>Devices signed in to your account. A session ends 30 days after it signed in. Signing out other devices leaves AI access tokens as they are.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y divide-hairline border-y border-hairline">
          {sessions.map((s) => {
            const d = deviceLabel(s.userAgent);
            const Icon = d.mobile ? Smartphone : Monitor;
            return (
              <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm">
                    {d.label}
                    {s.current && (
                      <Badge variant="outline" className="h-4 border-inflow/30 px-1.5 text-[10px] text-inflow">
                        This device
                      </Badge>
                    )}
                  </div>
                  <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                    {s.ipAddress ?? "unknown IP"} · active {formatRelativeTime(s.lastActiveAt)}
                  </div>
                </div>
                {!s.current && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      startTransition(async () => {
                        const res = await callAction(() => revokeSessionAction(s.id));
                        if (!res.ok) toast.error(res.error);
                      })
                    }
                  >
                    Sign out
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
      {others > 0 && (
        <CardFooter className="justify-end pt-4">
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const res = await callAction(() => revokeOtherSessionsAction());
                if (res.ok) toast.success("Signed out of all other devices.");
                else toast.error(res.error);
              })
            }
          >
            <LogOut /> Sign out other devices
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
