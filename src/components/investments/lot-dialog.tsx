"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { addLotAction } from "@/lib/actions/investments";
import type { SecurityType } from "@/lib/db/schema";
import { formatQuantity } from "@/lib/finance/investments";
import { decimalToScaled, formatCents, quantityTimesPriceToCents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";

const DECIMAL_RE = /^\d{1,12}(\.\d{1,6})?$/;
const TICKER_RE = /^[A-Z0-9][A-Z0-9.^=\-]{0,19}$/;

type LotSecurityType = Exclude<SecurityType, "option">;
const TYPE_LABEL: Record<LotSecurityType, string> = {
  equity: "Stock",
  etf: "ETF",
  mutual_fund: "Mutual fund",
  fixed_income: "Bond",
  crypto: "Crypto",
  cash: "Cash / money market",
  other: "Other",
};

export interface LotPreset {
  accountId: string;
  ticker: string;
  name: string;
  securityType: SecurityType;
}

export function LotDialog({
  open,
  onOpenChange,
  accounts,
  preset,
  today,
  currency,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Manual investment accounts the caller can edit. */
  accounts: { id: string; name: string }[];
  /** Adding another lot to an existing holding locks account and ticker. */
  preset: LotPreset | null;
  today: string;
  currency: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open && (
          <LotForm
            key={preset ? `${preset.accountId}|${preset.ticker}` : "new"}
            accounts={accounts}
            preset={preset}
            today={today}
            currency={currency}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function LotForm({
  accounts,
  preset,
  today,
  currency,
  onDone,
}: {
  accounts: { id: string; name: string }[];
  preset: LotPreset | null;
  today: string;
  currency: string;
  onDone: () => void;
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(preset?.accountId ?? accounts[0]?.id ?? "");
  const [ticker, setTicker] = useState(preset?.ticker ?? "");
  const [name, setName] = useState(preset?.name ?? "");
  const [securityType, setSecurityType] = useState<LotSecurityType>(
    preset && preset.securityType !== "option" ? preset.securityType : "equity",
  );
  const [date, setDate] = useState(today);
  const [quantity, setQuantity] = useState("");
  const [costPerShare, setCostPerShare] = useState("");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  if (!accounts.length) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Add a holding</DialogTitle>
          <DialogDescription>
            Manual holdings live in a manual investment or retirement account. Connected brokerages sync their own positions.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onDone}>
            Close
          </Button>
          <Button asChild>
            <Link href="/accounts">Create a manual account</Link>
          </Button>
        </DialogFooter>
      </>
    );
  }

  const isCash = securityType === "cash";
  const unitCost = isCash ? "1" : costPerShare;
  const qtyValid = DECIMAL_RE.test(quantity) && decimalToScaled(quantity, 6) > 0n;
  const costValid = DECIMAL_RE.test(unitCost);
  const tickerValid = TICKER_RE.test(ticker);
  const valid = !!accountId && tickerValid && qtyValid && costValid && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today;
  const total = qtyValid && costValid ? quantityTimesPriceToCents(quantity, unitCost) : null;

  function submit() {
    startTransition(async () => {
      const res = await saveOnce((saveId) => addLotAction({ accountId, ticker, name: name || null, securityType, date, quantity, costPerShare: unitCost }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`Added ${formatQuantity(quantity)} ${res.data.ticker}.`);
      router.refresh();
      onDone();
    });
  }

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending) submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{preset ? `Add a lot of ${preset.ticker}` : "Add a holding"}</DialogTitle>
        <DialogDescription>
          Each purchase is a tax lot. The holding is valued from cached market quotes, and the account&apos;s balance becomes the sum of
          its holdings.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="lot-account">Account</Label>
          <Select value={accountId} onValueChange={setAccountId} disabled={!!preset}>
            <SelectTrigger id="lot-account" className="w-full">
              <SelectValue placeholder="Choose an account" />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
          <div className="grid gap-2">
            <Label htmlFor="lot-ticker">Ticker</Label>
            <Input
              id="lot-ticker"
              value={ticker}
              onChange={(e) => setTicker(e.target.value.toUpperCase().replace(/\s/g, ""))}
              placeholder="VTI"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              disabled={!!preset}
              aria-invalid={ticker !== "" && !tickerValid ? true : undefined}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="lot-type">Type</Label>
            <Select value={securityType} onValueChange={(v) => setSecurityType(v as LotSecurityType)}>
              <SelectTrigger id="lot-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(TYPE_LABEL) as LotSecurityType[]).map((t) => (
                  <SelectItem key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {!preset && (
          <div className="grid gap-2">
            <Label htmlFor="lot-name">Name (optional)</Label>
            <Input id="lot-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Filled in from the quote when blank" />
          </div>
        )}

        <div className={isCash ? "grid grid-cols-2 gap-3" : "grid grid-cols-3 gap-3"}>
          <div className="grid gap-2">
            <Label htmlFor="lot-date">Purchase date</Label>
            <Input id="lot-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="lot-qty">{isCash ? "Amount" : "Shares"}</Label>
            <Input
              id="lot-qty"
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value.trim())}
              placeholder="0"
              className="num"
              aria-invalid={quantity !== "" && !qtyValid ? true : undefined}
            />
          </div>
          {!isCash && (
            <div className="grid gap-2">
              <Label htmlFor="lot-cost">Cost per share</Label>
              <Input
                id="lot-cost"
                inputMode="decimal"
                value={costPerShare}
                onChange={(e) => setCostPerShare(e.target.value.trim().replace(/^\$/, ""))}
                placeholder="0.00"
                className="num"
                aria-invalid={costPerShare !== "" && !costValid ? true : undefined}
              />
            </div>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          Cost basis{" "}
          <span className="num font-medium text-foreground">{total === null ? "—" : formatCents(total, { currency })}</span>
          <span className="text-xs"> · up to 6 decimal places for shares and prices</span>
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid || pending}>
          {pending && <Spinner />} Add lot
        </Button>
      </DialogFooter>
    </form>
  );
}
