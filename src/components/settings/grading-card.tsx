"use client";

import { Award, ExternalLink } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { saveGradingSettingsAction } from "@/lib/actions/collections";
import { callAction } from "@/lib/call-action";
import type { PsaUsage } from "@/lib/market/psa";

/** Settings → Household: the PSA key for looking up graded cards' certs (write-only) and today's count. */
export function GradingCard({ usage, canEdit }: { usage: PsaUsage; canEdit: boolean }) {
  const [token, setToken] = useState("");
  const [pending, startTransition] = useTransition();

  function save(psaToken: string | null) {
    startTransition(async () => {
      const res = await callAction(() => saveGradingSettingsAction({ psaToken }));
      if (!res.ok) return void toast.error(res.error);
      setToken("");
      toast.success(psaToken === null ? "PSA key removed." : "PSA key saved.");
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Award className="size-4" /> Graded cards
        </CardTitle>
        <CardDescription>
          With a PSA key, a PSA slab’s cert number fills in its card, set and grade on Collections. Only the cert number is sent. Other graders have no
          lookup to use: their cert pages are linked instead.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <p className="text-xs text-muted-foreground">
          PSA key {usage.configured ? <span className="text-inflow">saved</span> : <span className="text-warning">not set</span>} ·{" "}
          <span className="num">{usage.usedToday}</span> of <span className="num">{usage.limit}</span> lookups used today
        </p>
        {canEdit && (
          <div className="grid gap-2">
            <Label htmlFor="psa-key">{usage.configured ? "Replace the PSA key" : "PSA key"}</Label>
            <Input
              id="psa-key"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={usage.configured ? "Leave empty to keep the saved key" : "Paste the access token from PSA"}
            />
            <a
              href="https://www.psacard.com/publicapi"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline underline-offset-2"
            >
              Get a free key from PSA (with a PSA account) <ExternalLink className="size-3" aria-hidden />
            </a>
            <p className="text-xs text-muted-foreground">PSA’s free key allows {usage.limit} lookups a day; Wyvern Money stops there.</p>
          </div>
        )}
      </CardContent>
      {canEdit && (
        <CardFooter className="justify-end gap-2 border-t border-hairline pt-4">
          {usage.configured && (
            <Button variant="ghost" size="sm" onClick={() => save(null)} disabled={pending}>
              Remove key
            </Button>
          )}
          <Button size="sm" onClick={() => save(token.trim())} disabled={pending || !token.trim()}>
            {pending && <Spinner />} Save
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
