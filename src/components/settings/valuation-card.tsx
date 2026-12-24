"use client";

import { ExternalLink, Home } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { saveValuationSettingsAction } from "@/lib/actions/property";
import { callAction } from "@/lib/call-action";
import { MAX_MONTHLY_LIMIT, type ValuationUsage } from "@/lib/property/info";

/** Settings → Household: the RentCast key (write-only) and the monthly lookup cap. */
export function ValuationCard({ usage, canEdit }: { usage: ValuationUsage; canEdit: boolean }) {
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState(String(usage.limit));
  const [pending, startTransition] = useTransition();
  const limitNumber = Number(limit);
  const limitOk = Number.isInteger(limitNumber) && limitNumber >= 1 && limitNumber <= MAX_MONTHLY_LIMIT;

  function save(apiKey: string | null | undefined) {
    startTransition(async () => {
      const res = await callAction(() => saveValuationSettingsAction({ apiKey, monthlyLimit: limitNumber }));
      if (!res.ok) return void toast.error(res.error);
      setKey("");
      toast.success(apiKey === null ? "RentCast key removed." : apiKey ? "RentCast key saved." : "Saved.");
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Home className="size-4" /> Home values
        </CardTitle>
        <CardDescription>
          Zillow and Redfin have no API for this and don’t allow automated reading of their pages, so property accounts get automatic estimates from
          RentCast, with your own API key. Only a property’s address is sent, and only for properties set to use it.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <p className="text-xs text-muted-foreground">
          API key {usage.configured ? <span className="text-inflow">saved</span> : <span className="text-warning">not set</span>} ·{" "}
          <span className="num">{usage.used}</span> of <span className="num">{usage.limit}</span> lookups used this month
        </p>
        {canEdit && (
          <>
            <div className="grid gap-2">
              <Label htmlFor="rentcast-key">{usage.configured ? "Replace the API key" : "RentCast API key"}</Label>
              <Input
                id="rentcast-key"
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={usage.configured ? "Leave empty to keep the saved key" : "Paste the key from your RentCast dashboard"}
              />
              <a
                href="https://app.rentcast.io/app/api"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline underline-offset-2"
              >
                Get a key on RentCast (free Developer plan) <ExternalLink className="size-3" aria-hidden />
              </a>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rentcast-cap">Lookups per month, at most</Label>
              <Input
                id="rentcast-cap"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_MONTHLY_LIMIT}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                className="num w-28"
              />
              <p className="text-xs text-muted-foreground">
                The free plan includes 50 lookups a month, and RentCast charges for each one past that instead of refusing it, so Wyvern Money stops at
                this number. One lookup per property per month is all the automatic update uses.
              </p>
            </div>
          </>
        )}
      </CardContent>
      {canEdit && (
        <CardFooter className="justify-end gap-2 border-t border-hairline pt-4">
          {usage.configured && (
            <Button variant="ghost" size="sm" onClick={() => save(null)} disabled={pending}>
              Remove key
            </Button>
          )}
          <Button size="sm" onClick={() => save(key.trim() || undefined)} disabled={pending || !limitOk || (!usage.configured && !key.trim())}>
            {pending && <Spinner />} Save
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
