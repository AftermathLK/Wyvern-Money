"use client";

import { Network, Scale, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/shell/user-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { addMemberAction, setMemberActiveAction, setMemberRoleAction, signOutMemberEverywhereAction } from "@/lib/actions/household";
import { setTrustedProxyEnabledAction, updateHouseholdSplitAction } from "@/lib/actions/security";
import { callAction } from "@/lib/call-action";
import type { HouseholdMember } from "@/lib/data/household";
import { allocateCents, decimalToScaled } from "@/lib/money";
import { cn } from "@/lib/utils";

function AddMemberDialog({ open, onOpenChange, canAddAdmin }: { open: boolean; onOpenChange: (o: boolean) => void; canAddAdmin: boolean }) {
  const [form, setForm] = useState({ email: "", displayName: "", role: "member" as "admin" | "member", password: "" });
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add household member</DialogTitle>
          <DialogDescription>
            They can sign in with this email and the initial password, then change it in Settings. New members see shared
            accounts only — never anyone’s personal accounts.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="m-name">Name</Label>
            <Input id="m-name" value={form.displayName} onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="m-email">Email</Label>
            <Input id="m-email" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
          </div>
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="m-pw">Initial password</Label>
              <Input
                id="m-pw"
                type="password"
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="am-role">Role</Label>
              <Select value={form.role} onValueChange={(v) => setForm((f) => ({ ...f, role: v as "admin" | "member" }))}>
                <SelectTrigger id="am-role" className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">Member</SelectItem>
                  {canAddAdmin && <SelectItem value="admin">Admin</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button
            disabled={pending || !form.email || !form.displayName || !form.password}
            onClick={() =>
              startTransition(async () => {
                const res = await callAction(() => addMemberAction(form));
                if (!res.ok) return void toast.error(res.error);
                toast.success(`${form.displayName} added.`);
                setForm({ email: "", displayName: "", role: "member", password: "" });
                onOpenChange(false);
              })
            }
          >
            {pending && <Spinner />} Add member
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MembersCard({
  members,
  meId,
  myRole,
}: {
  members: HouseholdMember[];
  meId: string;
  myRole: "owner" | "admin" | "member";
}) {
  const [adding, setAdding] = useState(false);
  const [pending, startTransition] = useTransition();
  const canManage = myRole === "owner" || myRole === "admin";

  function run(fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>) {
    startTransition(async () => {
      const res = await callAction(fn);
      if (!res.ok) toast.error(res.error);
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="size-4" /> Household members
        </CardTitle>
        <CardDescription>Roles govern household administration only. They never grant access to personal accounts.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y divide-hairline border-y border-hairline">
          {members.map((m) => {
            const editable = canManage && m.id !== meId && m.role !== "owner" && (myRole === "owner" || m.role === "member");
            return (
              <li key={m.id} className={cn("flex items-center gap-3 px-4 py-2.5", !m.isActive && "opacity-60")}>
                <UserAvatar name={m.displayName} color={m.avatarColor} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="truncate">{m.displayName}</span>
                    {m.id === meId && <span className="text-xs text-muted-foreground">(you)</span>}
                    {m.totpEnabled && <ShieldCheck className="size-3.5 text-inflow" aria-label="2FA on" />}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                </div>
                {!m.isActive && <Badge variant="outline">Inactive</Badge>}
                {editable ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="xs" variant="outline" className="capitalize" disabled={pending}>
                        {m.role}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {myRole === "owner" && (
                        <DropdownMenuItem onSelect={() => run(() => setMemberRoleAction({ userId: m.id, role: m.role === "admin" ? "member" : "admin" }))}>
                          Make {m.role === "admin" ? "member" : "admin"}
                        </DropdownMenuItem>
                      )}
                      {m.isActive && (
                        <DropdownMenuItem
                          onSelect={() =>
                            run(async () => {
                              const res = await callAction(() => signOutMemberEverywhereAction({ userId: m.id }));
                              if (res.ok) toast.success(`${m.displayName} was signed out on every device; any AI access tokens of theirs were revoked.`);
                              return res;
                            })
                          }
                        >
                          Sign out everywhere
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        variant={m.isActive ? "destructive" : "default"}
                        onSelect={() => run(() => setMemberActiveAction({ userId: m.id, active: !m.isActive }))}
                      >
                        {m.isActive ? "Deactivate (signs out)" : "Reactivate"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Badge variant="secondary" className="capitalize">
                    {m.role}
                  </Badge>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
      {canManage && (
        <CardFooter className="justify-end pt-4">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <UserPlus /> Add member
          </Button>
          <AddMemberDialog open={adding} onOpenChange={setAdding} canAddAdmin={myRole === "owner"} />
        </CardFooter>
      )}
    </Card>
  );
}

const bpsToPct = (bps: number) => (bps / 100).toFixed(2).replace(/\.?0+$/, "");

export function SplitRatioCard({
  members,
  shares,
  canEdit,
}: {
  members: HouseholdMember[];
  shares: Record<string, number>;
  canEdit: boolean;
}) {
  const active = members.filter((m) => m.isActive);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(active.map((m) => [m.id, bpsToPct(shares[m.id] ?? 0)])),
  );
  const [pending, startTransition] = useTransition();
  const bps = active.map((m) => {
    const v = (values[m.id] ?? "").trim();
    return /^\d{1,3}(\.\d{0,2})?$/.test(v) ? Number(decimalToScaled(v, 2)) : null;
  });
  const total = bps.every((b) => b !== null) ? (bps as number[]).reduce((a, b) => a + b, 0) : null;

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Scale className="size-4" /> Default expense split
        </CardTitle>
        <CardDescription>How shared expenses are divided unless a transaction says otherwise.</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-2">
        {active.map((m, i) => (
          <div key={m.id} className="flex items-center gap-3">
            <UserAvatar name={m.displayName} color={m.avatarColor} />
            <span className="min-w-0 flex-1 truncate text-sm">{m.displayName}</span>
            <div className="relative w-28">
              <Input
                disabled={!canEdit}
                value={values[m.id] ?? ""}
                inputMode="decimal"
                onChange={(e) => setValues((v) => ({ ...v, [m.id]: e.target.value }))}
                className={cn("num h-8 pr-7 text-right", bps[i] === null && "border-destructive")}
                aria-label={`${m.displayName} share`}
              />
              <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-sm text-muted-foreground">%</span>
            </div>
          </div>
        ))}
        <div className="flex justify-end text-sm">
          <span className="text-muted-foreground">Total&nbsp;</span>
          <span className={cn("num font-medium", total === 10000 ? "text-inflow" : "text-warning")}>
            {total === null ? "—" : `${bpsToPct(total)}%`}
          </span>
        </div>
      </CardContent>
      {canEdit && (
        <CardFooter className="justify-between border-t border-hairline pt-4">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const even = allocateCents(10000, active.map(() => 1));
              setValues(Object.fromEntries(active.map((m, i) => [m.id, bpsToPct(even[i])])));
            }}
          >
            Split evenly
          </Button>
          <Button
            size="sm"
            disabled={pending || total !== 10000}
            onClick={() =>
              startTransition(async () => {
                const res = await callAction(() => updateHouseholdSplitAction(
                  Object.fromEntries(active.map((m, i) => [m.id, bps[i] as number]).filter(([, v]) => (v as number) > 0)),
                ));
                if (res.ok) toast.success("Default split saved.");
                else toast.error(res.error);
              })
            }
          >
            {pending && <Spinner />} Save
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

export function TrustedProxyCard({
  enabled,
  secretConfigured,
  header,
  headerProblem,
  canEdit,
  twoFactor,
}: {
  enabled: boolean;
  secretConfigured: boolean;
  header: string;
  /** Why the identity header can't name a person; header SSO stays off until it's changed. */
  headerProblem: string | null;
  canEdit: boolean;
  /** Whether the viewer has 2FA on: a code is asked for too. */
  twoFactor: boolean;
}) {
  const [pending, startTransition] = useTransition();
  /** Switching it on: asking for the password first. */
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  function reset() {
    setConfirming(false);
    setPassword("");
    setCode("");
  }
  function save(on: boolean) {
    startTransition(async () => {
      const res = await callAction(() => setTrustedProxyEnabledAction(on ? { enabled: true, password, code } : { enabled: false }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(on ? "Header SSO enabled." : "Header SSO disabled.");
      reset();
    });
  }
  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Network className="size-4" /> Reverse-proxy single sign-on
        </CardTitle>
        <CardDescription>
          Trust an identity header from Authelia, Authentik or oauth2-proxy. Requires the proxy to send{" "}
          <code className="text-foreground">x-wyvern-proxy-secret</code> matching <code className="text-foreground">TRUSTED_PROXY_SECRET</code>.
          Users must already exist here — nothing is auto-provisioned.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-hairline p-3">
          <span className="grid gap-0.5">
            <span className="font-medium">Enable header SSO</span>
            <span className="text-xs text-muted-foreground">
              Identity header: <code className="text-foreground">{header}</code> · secret{" "}
              {secretConfigured ? <span className="text-inflow">configured</span> : <span className="text-warning">not set</span>}
            </span>
          </span>
          <Switch
            checked={enabled || confirming}
            aria-label="Enable header SSO"
            disabled={!canEdit || pending || ((!secretConfigured || !!headerProblem) && !enabled)}
            onCheckedChange={(v) => (enabled ? save(false) : v ? setConfirming(true) : reset())}
          />
        </div>
        {confirming && !enabled && (
          <form
            className="grid gap-3 sm:max-w-sm"
            onSubmit={(e) => {
              e.preventDefault();
              save(true);
            }}
          >
            <p className="text-muted-foreground">
              From then on the proxy decides who signs in as whom, you included. Confirm it&apos;s you with your password
              {twoFactor ? " and a current authenticator (or recovery) code" : ""}.
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="sso-pw">Password</Label>
              <Input id="sso-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            </div>
            {twoFactor && (
              <div className="grid gap-1.5">
                <Label htmlFor="sso-code">Code</Label>
                <Input id="sso-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="num" />
              </div>
            )}
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={pending || !password || (twoFactor && code.trim().length < 6)}>
                {pending && <Spinner />} Enable
              </Button>
              <Button size="sm" type="button" variant="ghost" onClick={reset}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        {headerProblem && (
          <p className="text-xs text-warning">
            {headerProblem} Header sign-in stays off until it is changed.
          </p>
        )}
        {!secretConfigured && (
          <p className="text-xs text-muted-foreground">
            Set <code>TRUSTED_PROXY_SECRET</code> (16+ characters) in the server environment to allow enabling this.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
