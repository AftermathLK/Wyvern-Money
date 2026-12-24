"use client";

import { Check, Copy, Link2, MailPlus } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { createInviteAction, revokeInviteAction } from "@/lib/actions/invites";
import { callAction } from "@/lib/call-action";
import { copyText } from "@/lib/copy-text";
import type { InviteView } from "@/lib/data/invites";
import { formatRelativeTime } from "@/lib/dates";

const EXPIRY = [
  { value: "24", label: "24 hours" },
  { value: "72", label: "3 days" },
  { value: "168", label: "7 days" },
];

export function InvitesCard({ invites, canInviteAdmin }: { invites: InviteView[]; canInviteAdmin: boolean }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [expiry, setExpiry] = useState("72");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  function create() {
    startTransition(async () => {
      const res = await callAction(() => createInviteAction({ email, role, expiresInHours: Number(expiry) as 24 | 72 | 168 }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setLink(res.data.url);
      setCopied(false);
      setEmail("");
    });
  }

  async function copy() {
    if (!link) return;
    if (await copyText(link)) {
      setCopied(true);
      toast.success("Invite link copied.");
    } else toast.error("Couldn't copy — select the link and copy it manually.");
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MailPlus className="size-4" /> Invite links
        </CardTitle>
        <CardDescription>Single-use, expiring links. Send one privately; whoever opens it first creates their own account and password.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <div className="grid gap-1.5">
            <Label htmlFor="invite-email" className="text-xs">
              Email <span className="text-muted-foreground">(optional — locks the link to it)</span>
            </Label>
            <Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="partner@example.com" />
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as "member" | "admin")}>
              <SelectTrigger className="w-full sm:w-28" aria-label="Role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">Member</SelectItem>
                {canInviteAdmin && <SelectItem value="admin">Admin</SelectItem>}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs">Expires after</Label>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger className="w-full sm:w-28" aria-label="Expires after">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY.map((e) => (
                  <SelectItem key={e.value} value={e.value}>
                    {e.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex justify-end">
          <Button size="sm" onClick={create} disabled={pending}>
            {pending ? <Spinner /> : <Link2 />} Create invite link
          </Button>
        </div>

        {link && (
          <Alert>
            <Link2 />
            <AlertDescription className="grid gap-2">
              <span>This link is shown only once. Copy it now.</span>
              <div className="flex gap-2">
                <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" aria-label="Invite link" />
                <Button size="sm" variant="outline" onClick={copy} aria-label="Copy invite link">
                  {copied ? <Check /> : <Copy />}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
      {invites.length > 0 && (
        <ul className="divide-y divide-hairline border-t border-hairline">
          {invites.map((i) => (
            <li key={i.id} className="flex items-center gap-3 px-6 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate">{i.email ?? "Anyone with the link"}</div>
                <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                  <span className="capitalize">{i.role}</span> · by {i.createdBy ?? "unknown"} ·{" "}
                  {i.usedAt ? `used ${formatRelativeTime(i.usedAt)}${i.usedBy ? ` by ${i.usedBy}` : ""}` : `expires ${formatRelativeTime(i.expiresAt)}`}
                </div>
              </div>
              {i.usedAt ? (
                <Badge variant="outline" className="border-inflow/30 text-inflow">
                  Joined
                </Badge>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await callAction(() => revokeInviteAction({ id: i.id }));
                      if (res.ok) toast.success("Invite revoked.");
                      else toast.error(res.error);
                    })
                  }
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
