"use client";

import { Lock } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { deleteProviderConfigAction, saveProviderConfigAction } from "@/lib/actions/connections";
import { callAction } from "@/lib/call-action";
import type { ProviderMeta } from "@/lib/providers/meta";
import type { ProviderStatus } from "@/lib/providers/config";
import type { MemberLite } from "./sharing-dialog";

/**
 * Household provider credentials (owner/admin). Secret fields are write-only: the browser only ever
 * sees a masked hint, and leaving a secret blank keeps the stored value.
 */
export function ProviderConfigDialog({
  meta,
  status,
  members,
  me,
  open,
  onOpenChange,
}: {
  meta: ProviderMeta;
  status: ProviderStatus;
  members: MemberLite[];
  me: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const fromEnv = status.source === "env";
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(meta.configFields.map((f) => [f.key, f.secret ? "" : (status.publicValues[f.key] ?? "")])),
  );
  const [holder, setHolder] = useState(me);
  const [pending, startTransition] = useTransition();
  // Asked with the key itself: a stored key keeps the person it was saved for.
  const askHolder = !!meta.personalKeys && members.length > 1 && meta.configFields.some((f) => f.secret && values[f.key]?.trim());

  function save() {
    startTransition(async () => {
      const res = await callAction(() => saveProviderConfigAction({ provider: meta.id, values, ...(askHolder ? { keyHolderUserId: holder } : {}) }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      res.data.warnings.forEach((w) => toast.warning(w));
      toast.success(`${meta.name} settings saved (encrypted).`, {
        description: meta.id === "manual" ? undefined : `Next: press Connect on the ${meta.name} card to import accounts.`,
      });
      onOpenChange(false);
    });
  }

  function remove() {
    startTransition(async () => {
      const res = await callAction(() => deleteProviderConfigAction({ provider: meta.id }));
      if (res.ok) {
        toast.success(`${meta.name} settings removed.`);
        onOpenChange(false);
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{meta.name} settings</DialogTitle>
          <DialogDescription>
            {fromEnv
              ? "Configured by environment variables on the server — they take precedence over values saved here."
              : "Stored AES-256-GCM encrypted in the database. Secrets are never sent back to the browser."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
          {meta.configFields.map((f) => {
            const hint = status.publicValues[f.key];
            const id = `cfg-${meta.id}-${f.key}`;
            return (
              <div key={f.key} className="grid gap-1.5">
                <Label htmlFor={id} className="flex items-center gap-2">
                  {f.label}
                  {f.secret && <Lock className="size-3 text-muted-foreground" />}
                  {f.required && <span className="text-xs text-muted-foreground">required</span>}
                </Label>
                {f.type === "select" ? (
                  <Select
                    disabled={fromEnv}
                    value={values[f.key] || undefined}
                    onValueChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))}
                  >
                    <SelectTrigger id={id} className="w-full">
                      <SelectValue placeholder="Choose…" />
                    </SelectTrigger>
                    <SelectContent>
                      {f.options?.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : f.type === "textarea" ? (
                  <Textarea
                    id={id}
                    disabled={fromEnv}
                    value={values[f.key]}
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))}
                    placeholder={f.secret && hint ? `Stored (${hint}) — paste to replace` : f.placeholder}
                    className="min-h-24 font-mono text-xs"
                    spellCheck={false}
                  />
                ) : (
                  <Input
                    id={id}
                    disabled={fromEnv}
                    type={f.type === "password" ? "password" : "text"}
                    value={values[f.key]}
                    autoComplete="off"
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))}
                    placeholder={f.secret && hint ? `Stored (${hint}) — type to replace` : f.placeholder}
                  />
                )}
                {f.envVar && (
                  <span className="text-[11px] text-muted-foreground">
                    env: <code>{f.envVar}</code>
                  </span>
                )}
              </div>
            );
          })}
          {askHolder && (
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-key-holder">Whose {meta.name} account is it?</Label>
              <Select value={holder} onValueChange={setHolder}>
                <SelectTrigger id="cfg-key-holder" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {members.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.displayName}
                      {m.id === me ? " (you)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="text-[11px] text-muted-foreground">
                A personal key opens one person&apos;s brokerages, so only they can connect with it. Commercial keys work for everyone, whoever is
                chosen here.
              </span>
            </div>
          )}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          {status.source === "db" ? (
            <Button variant="ghost" className="text-destructive" disabled={pending} onClick={remove}>
              Remove saved settings
            </Button>
          ) : (
            <Badge variant="outline" className="w-fit">
              {fromEnv ? "Source: environment" : "Not configured"}
            </Badge>
          )}
          <Button onClick={save} disabled={pending || fromEnv}>
            {pending && <Spinner />} Validate &amp; save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
