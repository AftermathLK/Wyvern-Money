"use client";

import { ExternalLink, Home } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { updateManualBalanceAction } from "@/lib/actions/accounts";
import { estimatePropertyValueAction, savePropertyDetailsAction } from "@/lib/actions/property";
import { callAction } from "@/lib/call-action";
import type { AccountView } from "@/lib/data/accounts";
import { dayLabel } from "@/lib/dates";
import { balanceToTyped } from "@/lib/finance/typed-balance";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";
import { redfinSearchUrl, zillowUrl } from "@/lib/property/info";
import { BalanceInput } from "./balance-input";
import { LIABILITY_CLASSES } from "./labels";

export function BalanceDialog({ account, open, onOpenChange }: { account: AccountView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const initial = centsToDecimalString(balanceToTyped(account.currentBalanceCents, account.accountClass));
  const [value, setValue] = useState(initial);
  const property = account.property;
  const [address, setAddress] = useState(property?.info?.address ?? "");
  const [autoValue, setAutoValue] = useState(property?.info?.autoValue ?? false);
  const [pending, startTransition] = useTransition();
  const [estimating, startEstimate] = useTransition();
  const liability = LIABILITY_CLASSES.has(account.accountClass);
  const detailsChanged = !!property && (address.trim() !== (property.info?.address ?? "") || autoValue !== (property.info?.autoValue ?? false));

  async function saveDetails(): Promise<boolean> {
    if (!detailsChanged) return true;
    const res = await callAction(() => savePropertyDetailsAction({ accountId: account.id, address: address.trim(), autoValue }));
    if (!res.ok) toast.error(res.error);
    return res.ok;
  }

  function save() {
    startTransition(async () => {
      if (!(await saveDetails())) return;
      if (value !== initial) {
        const res = await callAction(() => updateManualBalanceAction({ accountId: account.id, balance: value }));
        if (!res.ok) return void toast.error(res.error);
      }
      toast.success(`${account.name} updated.`);
      onOpenChange(false);
    });
  }

  function estimate() {
    startEstimate(async () => {
      if (!(await saveDetails())) return;
      const res = await callAction(() => estimatePropertyValueAction({ accountId: account.id }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(`${account.name}: RentCast estimates ${formatCents(res.data.cents)}. Recorded as today’s value.`);
      onOpenChange(false);
    });
  }

  const last = property?.info?.last;
  const valuation = property?.valuation;
  const left = valuation ? Math.max(0, valuation.limit - valuation.used) : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={property ? "sm:max-w-md" : "sm:max-w-sm"}>
        <DialogHeader>
          <DialogTitle>Update value</DialogTitle>
          <DialogDescription>Records today’s {liability ? "amount owed" : "value"} and a balance snapshot.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="bal">{liability ? "Amount owed" : "Current value"}</Label>
          <BalanceInput id="bal" value={value} onChange={setValue} accountClass={account.accountClass} currency={account.currency} autoFocus />
        </div>

        {property && (
          <>
            <Separator />
            <div className="grid gap-3">
              <div className="grid gap-2">
                <Label htmlFor="addr" className="flex items-center gap-1.5">
                  <Home className="size-3.5" /> Property address
                </Label>
                <Input id="addr" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="123 Main St, Springfield, IL 62701" maxLength={300} />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>Look it up yourself:</span>
                  <LookupLink href={address.trim() ? zillowUrl(address) : null}>Zillow</LookupLink>
                  <LookupLink href={address.trim() ? redfinSearchUrl(address) : null}>Redfin (through DuckDuckGo)</LookupLink>
                </div>
              </div>

              {last && (
                <p className="text-xs text-muted-foreground">
                  RentCast estimate on {dayLabel(last.date, true)}: <span className="num text-foreground">{formatCents(last.cents)}</span>
                  {last.lowCents !== null && last.highCents !== null && (
                    <>
                      {" "}
                      (range <span className="num">{formatCents(last.lowCents)}</span> to <span className="num">{formatCents(last.highCents)}</span>)
                    </>
                  )}
                </p>
              )}
              {property.info?.error && (
                <p className="text-xs text-warning">
                  Last lookup{property.info.errorDate ? ` (${dayLabel(property.info.errorDate, true)})` : ""}: {property.info.error}
                </p>
              )}

              {valuation?.configured ? (
                <>
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-hairline p-3">
                    <Label htmlFor="auto" className="grid gap-0.5 font-normal">
                      <span className="text-sm font-medium">Update every month from RentCast</span>
                      <span className="text-xs text-muted-foreground">An automatic estimate replaces the value once a month.</span>
                    </Label>
                    <Switch id="auto" checked={autoValue} onCheckedChange={setAutoValue} disabled={!address.trim()} />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      <span className="num">{left}</span> of <span className="num">{valuation.limit}</span> lookups left this month
                    </span>
                    <Button variant="outline" size="sm" onClick={estimate} disabled={estimating || pending || !address.trim() || left === 0}>
                      {estimating && <Spinner />} Get an estimate now
                    </Button>
                  </div>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Automatic estimates use RentCast with your household’s own API key; an admin adds it in{" "}
                  <Link href="/settings/household" className="underline underline-offset-2">
                    Settings → Household
                  </Link>
                  .
                </p>
              )}
            </div>
          </>
        )}

        <DialogFooter>
          <Button onClick={save} disabled={pending || estimating || parseMoneyToCents(value) === null}>
            {pending && <Spinner />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LookupLink({ href, children }: { href: string | null; children: React.ReactNode }) {
  if (!href) return <span className="opacity-50">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-2">
      {children}
      <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}
