"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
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
import { Switch } from "@/components/ui/switch";
import { setInvertSignAction, updateAccountSettingsAction } from "@/lib/actions/accounts";
import type { ActionResult } from "@/lib/actions/result";
import { callAction } from "@/lib/call-action";
import type { AccountView } from "@/lib/data/accounts";
import type { AccountClass } from "@/lib/db/schema/enums";
import { sideChangeTurnsSign } from "@/lib/finance/typed-balance";
import { formatCents } from "@/lib/money";
import { ACCOUNT_CLASS_LABELS, LIABILITY_CLASSES } from "./labels";

function ToggleRow({
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-start justify-between gap-4 rounded-lg border border-hairline p-3">
      <span className="grid gap-0.5 text-sm">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );
}

/** Owner-only account settings: name, type, net worth inclusion, invert sign, archive. */
export function AccountSettingsDialog({
  account,
  open,
  onOpenChange,
}: {
  account: AccountView;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [name, setName] = useState(account.name);
  const [accountClass, setAccountClass] = useState<AccountClass>(account.accountClass);
  const [pending, startTransition] = useTransition();

  const owed = LIABILITY_CLASSES.has(accountClass);
  /** A hand-kept balance that turns from owned to owed with the new type, or back; a synced one keeps its feed's sign. */
  const turns = account.provider === "manual" && sideChangeTurnsSign(account.currentBalanceCents, account.accountClass, accountClass);
  const shown = formatCents(Math.abs(account.currentBalanceCents), { currency: account.currency });

  function run<T>(fn: () => Promise<ActionResult<T>>, success?: string | ((data: T) => string)) {
    startTransition(async () => {
      const res = await callAction(fn);
      if (res.ok) {
        if (success) toast.success(typeof success === "string" ? success : success(res.data));
      } else toast.error(res.error ?? "Something went wrong.");
    });
  }

  function saveBasics() {
    run(
      () =>
        updateAccountSettingsAction({
          accountId: account.id,
          customName: name.trim() === account.providerName ? null : name.trim() || null,
          accountClass,
        }),
      (data) => (data.turned ? `Account updated. Its balance now counts as money you ${owed ? "owe" : "have"}.` : "Account updated."),
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Account settings {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>
            {account.institutionName ?? "Manual"}
            {account.mask ? ` ···· ${account.mask}` : ""} · provider name “{account.providerName}”
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <div className="grid gap-2">
              <Label htmlFor="acct-name">Display name</Label>
              <Input id="acct-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </div>
            <Select value={accountClass} onValueChange={(v) => setAccountClass(v as AccountClass)} disabled={account.isCollection}>
              <SelectTrigger className="w-40" aria-label="Account type" title={account.isCollection ? "A collection stays a collection" : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ACCOUNT_CLASS_LABELS).map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {turns && (
              <p className="col-span-2 text-xs text-muted-foreground" role="status">
                {owed ? `The ${shown} you have here becomes ${shown} you owe` : `The ${shown} you owe here becomes ${shown} you have`}, on past days too.
                Transactions stay as they are.
              </p>
            )}
          </div>

          {account.foreign && (
            <p className="rounded-lg border border-hairline bg-muted/40 p-3 text-xs text-muted-foreground">
              This account is in {account.currency}, not the household&apos;s currency, so net worth, budgets and reports leave it out whatever the next
              two switches say: nothing is converted. Its own pages, Transactions and the forecast show it in {account.currency}.
            </p>
          )}
          <ToggleRow
            title="Include in net worth"
            description="Turn off for accounts you track but don't own outright."
            checked={account.includeInNetWorth}
            disabled={pending}
            onChange={(v) => run(() => updateAccountSettingsAction({ accountId: account.id, includeInNetWorth: v }))}
          />
          <ToggleRow
            title="Count in cash flow"
            description="Its money in and out counts as income and spending on Overview, Budget and Reports, and waits in the review queue. Investment and retirement accounts start off: buys, dividends and reinvestments aren't everyday money. Net worth, Investments and Taxes count it either way."
            checked={account.countsInCashFlow}
            disabled={pending || account.foreign}
            onChange={(v) => run(() => updateAccountSettingsAction({ accountId: account.id, countInCashFlow: v }))}
          />
          {!account.isCollection && (
            <ToggleRow
              title="Invert sign"
              description={
                account.mergedSources.length
                  ? "Merged account: unmerge its copies first, then invert the one that shows the wrong sign."
                  : "Flip this provider's polarity if balances or transactions show with the wrong sign. History is flipped too."
              }
              checked={account.invertSign}
              disabled={pending || account.mergedSources.length > 0}
              onChange={(v) =>
                run(() => setInvertSignAction({ accountId: account.id, invertSign: v }), v ? "Sign inverted." : "Sign restored.")
              }
            />
          )}
          <ToggleRow
            title="Hidden"
            description="Left out of account lists and pickers. Still counts in net worth, and its transactions still show."
            checked={account.isHidden}
            disabled={pending}
            onChange={(v) =>
              run(() => updateAccountSettingsAction({ accountId: account.id, isHidden: v }), v ? "Account hidden." : "Account shown.")
            }
          />
          <ToggleRow
            title="Archived"
            description="Hidden from lists and totals. Syncing continues; nothing is deleted."
            checked={account.isArchived}
            disabled={pending}
            onChange={(v) =>
              run(() => updateAccountSettingsAction({ accountId: account.id, isArchived: v }), v ? "Account archived." : "Account restored.")
            }
          />
        </div>

        <DialogFooter>
          <Button
            onClick={saveBasics}
            disabled={pending || (name.trim() === account.name && accountClass === account.accountClass) || !name.trim()}
          >
            Save name &amp; type
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
