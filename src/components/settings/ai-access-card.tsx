"use client";

import { Bot, Copy, KeyRound, ShieldAlert, Trash2 } from "lucide-react";
import { useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createAiTokenAction, revokeAiTokenAction } from "@/lib/actions/ai-access";
import { callAction } from "@/lib/call-action";
import { copyText } from "@/lib/copy-text";
import { dayLabel, formatRelativeTime } from "@/lib/dates";
import type { AiTokenView } from "@/lib/mcp/auth";
import { AI_TOKEN_DAYS, AI_TOKEN_DEFAULT_DAYS, AI_TOKEN_NAME_MAX, AI_TOKENS_MAX, type AiTokenDays } from "@/lib/mcp/rules";

type Stage = { kind: "idle" } | { kind: "add" } | { kind: "made"; token: string; name: string } | { kind: "revoke"; id: string };

const noSubscription = () => () => {};
/** The endpoint as this browser reaches it, and whether that address is https; null before hydration. */
const here = () => JSON.stringify({ url: `${window.location.origin}/api/mcp`, secure: window.isSecureContext });

async function copy(text: string, what: string) {
  if (await copyText(text)) toast.success(`${what} copied.`);
  else toast.error("Couldn't copy here: select it and copy it by hand.");
}

/** Read-only access for an AI assistant (MCP): the caller's own tokens, made with their password. */
export function AiAccessCard({ tokens, hasPassword, twoFactor }: { tokens: AiTokenView[]; hasPassword: boolean; twoFactor: boolean }) {
  const place = useSyncExternalStore(noSubscription, here, () => null);
  const endpoint = place ? (JSON.parse(place) as { url: string; secure: boolean }) : null;
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [name, setName] = useState("");
  const [days, setDays] = useState<AiTokenDays>(AI_TOKEN_DEFAULT_DAYS);
  const [personal, setPersonal] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, startTransition] = useTransition();
  const full = tokens.length >= AI_TOKENS_MAX;

  function reset() {
    setStage({ kind: "idle" });
    setName("");
    setDays(AI_TOKEN_DEFAULT_DAYS);
    setPersonal(false);
    setPassword("");
    setCode("");
  }

  function create() {
    startTransition(async () => {
      const res = await callAction(() => createAiTokenAction({ name, days, includePersonal: personal, password, code: twoFactor ? code : undefined }));
      setPassword("");
      setCode("");
      if (!res.ok) return void toast.error(res.error);
      setStage({ kind: "made", token: res.data.token, name: name.trim() });
    });
  }

  function revoke(id: string) {
    startTransition(async () => {
      const res = await callAction(() => revokeAiTokenAction(id));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Token revoked.");
      reset();
    });
  }

  const claudeCode = (token: string) => `claude mcp add --transport http wyvern-money ${endpoint?.url ?? "<address>/api/mcp"} --header "Authorization: Bearer ${token}"`;

  return (
    <Card className="border-hairline" id="ai-access">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="size-4" /> AI access
        </CardTitle>
        <CardDescription>
          Let an AI assistant that speaks MCP (Claude, ChatGPT and others) read your finances to answer questions. A token reads
          only what you see here, can&apos;t change anything, and leaves your personal accounts out unless you include them.{" "}
          <strong className="font-medium text-foreground">Whatever it reads goes to the AI service you connect.</strong>
        </CardDescription>
      </CardHeader>
      {tokens.length > 0 && (
        <CardContent className="p-0">
          <ul className="divide-y divide-hairline border-y border-hairline">
            {tokens.map((t) => (
              <li key={t.id} className="grid gap-2 px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="truncate">{t.name}</span>
                      <code className="text-xs text-muted-foreground">{t.hint}</code>
                      {t.expired ? (
                        <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-muted-foreground">
                          Expired
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-muted-foreground">
                          {t.includePersonal ? "Personal accounts too" : "Shared accounts"}
                        </Badge>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                      made {formatRelativeTime(t.createdAt)} · {t.expired ? "expired" : "until"} {dayLabel(t.expiresAt.slice(0, 10), true)} ·{" "}
                      {t.lastUsedAt ? `used ${formatRelativeTime(t.lastUsedAt)}` : "not used yet"}
                    </div>
                  </div>
                  {stage.kind === "idle" && (
                    <Button size="icon-xs" variant="ghost" aria-label={`Revoke ${t.name}`} onClick={() => setStage({ kind: "revoke", id: t.id })}>
                      <Trash2 />
                    </Button>
                  )}
                </div>
                {stage.kind === "revoke" && stage.id === t.id && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="flex-1">
                      {t.expired ? `Remove “${t.name}”?` : `Revoke “${t.name}”? Anything using it stops reading at once.`}
                    </span>
                    <Button size="sm" variant="destructive" disabled={pending} onClick={() => revoke(t.id)}>
                      {pending && <Spinner />} {t.expired ? "Remove" : "Revoke"}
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
              create();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="ai-name">Name</Label>
              <Input id="ai-name" value={name} maxLength={AI_TOKEN_NAME_MAX} placeholder="Claude on my laptop" onChange={(e) => setName(e.target.value)} autoFocus />
            </div>
            <div className="grid gap-1.5">
              <Label id="ai-days">Lasts</Label>
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={String(days)}
                onValueChange={(v) => v && setDays(Number(v) as AiTokenDays)}
                aria-labelledby="ai-days"
                className="justify-start"
              >
                {AI_TOKEN_DAYS.map((d) => (
                  <ToggleGroupItem key={d} value={String(d)} className="px-3">
                    {d === 365 ? "1 year" : `${d} days`}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="flex items-start gap-2.5">
              <Checkbox id="ai-personal" checked={personal} onCheckedChange={(v) => setPersonal(v === true)} className="mt-0.5" />
              <div className="grid gap-0.5">
                <Label htmlFor="ai-personal">Include my personal accounts</Label>
                <span className="text-xs text-muted-foreground">
                  Off: only the accounts the family shares. Another member&apos;s personal accounts are never included.
                </span>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              Confirm it&apos;s you with your password{twoFactor ? " and a current authenticator (or recovery) code" : ""}.
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="ai-pw">Password</Label>
              <Input id="ai-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            {twoFactor && (
              <div className="grid gap-1.5">
                <Label htmlFor="ai-code">Code</Label>
                <Input id="ai-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="num" />
              </div>
            )}
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={pending || !password || !name.trim() || (twoFactor && code.trim().length < 6)}>
                {pending && <Spinner />} Make token
              </Button>
              <Button size="sm" type="button" variant="ghost" onClick={reset}>
                Cancel
              </Button>
            </div>
          </form>
        </CardContent>
      )}
      {stage.kind === "made" && (
        <CardContent className="grid gap-3">
          <p className="text-sm">
            <strong className="font-medium">Copy the token for “{stage.name}” now:</strong> it isn&apos;t shown again. Put the
            address and the token in your AI app&apos;s MCP (connector) settings.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-url">Address</Label>
            <div className="flex gap-2">
              <Input id="ai-url" readOnly value={endpoint?.url ?? ""} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button size="icon-sm" variant="outline" aria-label="Copy address" onClick={() => endpoint && copy(endpoint.url, "Address")}>
                <Copy />
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-token">Token (send it as the header Authorization: Bearer …)</Label>
            <div className="flex gap-2">
              <Input id="ai-token" readOnly value={stage.token} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button size="icon-sm" variant="outline" aria-label="Copy token" onClick={() => copy(stage.token, "Token")}>
                <Copy />
              </Button>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ai-cc">Claude Code, in one line</Label>
            <div className="flex gap-2">
              <Input id="ai-cc" readOnly value={claudeCode(stage.token)} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button size="icon-sm" variant="outline" aria-label="Copy the Claude Code line" onClick={() => copy(claudeCode(stage.token), "Line")}>
                <Copy />
              </Button>
            </div>
          </div>
          {endpoint && !endpoint.secure && (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
              This address isn&apos;t secure (http): the token and what it reads would cross your network unencrypted. Give the AI
              app the secure (https) address instead.
            </p>
          )}
          <div>
            <Button size="sm" onClick={reset}>
              Done
            </Button>
          </div>
        </CardContent>
      )}
      {stage.kind === "idle" && (
        <CardFooter className="flex-wrap justify-end gap-x-3 gap-y-2 border-t border-hairline pt-4">
          {!hasPassword ? (
            <p className="mr-auto text-xs text-muted-foreground">Your account signs in through single sign-on, with no password here to confirm a token.</p>
          ) : full ? (
            <p className="mr-auto text-xs text-muted-foreground">
              <span className="num">{AI_TOKENS_MAX}</span> tokens is the most one person may keep.
            </p>
          ) : tokens.length === 0 ? (
            <p className="mr-auto text-xs text-muted-foreground">Nothing can read your data this way until you make a token.</p>
          ) : null}
          <Button size="sm" onClick={() => setStage({ kind: "add" })} disabled={!hasPassword || full}>
            <Bot /> Make a token
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
