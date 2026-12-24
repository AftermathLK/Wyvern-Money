"use client";

import { FileText, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { allowPaperlessAddressAction, removePaperlessAddressAction } from "@/lib/actions/household";
import { callAction } from "@/lib/call-action";

/** Settings → Household: the Paperless servers members may link on Paystubs. */
export function PaperlessCard({ addresses, canEdit }: { addresses: string[]; canEdit: boolean }) {
  const [address, setAddress] = useState("");
  const [pending, startTransition] = useTransition();

  function add() {
    startTransition(async () => {
      const res = await callAction(() => allowPaperlessAddressAction({ address }));
      if (!res.ok) return void toast.error(res.error);
      setAddress("");
      toast.success(`Members can link ${res.data.address} now.`);
    });
  }

  function remove(server: string) {
    startTransition(async () => {
      const res = await callAction(() => removePaperlessAddressAction({ address: server }));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Removed. A member linked to it can’t check it any more.");
    });
  }

  return (
    <Card className="border-hairline">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="size-4" /> Paperless
        </CardTitle>
        <CardDescription>
          The Paperless servers members may link on Paystubs. This server asks them from inside your network, so an owner or admin chooses which. One
          that an owner or admin links is added by itself.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {addresses.length ? (
          <ul className="grid grid-cols-1 gap-1">
            {addresses.map((a) => (
              <li key={a} className="flex min-h-8 items-center justify-between gap-2">
                <span className="truncate" title={a}>
                  {a}
                </span>
                {canEdit && (
                  <Button size="icon-sm" variant="ghost" aria-label={`Remove ${a}`} disabled={pending} onClick={() => remove(a)}>
                    <X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">None yet.</p>
        )}
        {canEdit && (
          <form
            className="grid gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Label htmlFor="paperless-address">Allow an address</Label>
            <div className="flex gap-2">
              <Input
                id="paperless-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="http://192.168.1.10:8000"
                autoComplete="off"
                maxLength={300}
              />
              <Button type="submit" variant="outline" disabled={pending || !address.trim()}>
                {pending && <Spinner />} Allow
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
