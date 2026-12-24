"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { setManualPriceAction } from "@/lib/actions/investments";
import { callAction } from "@/lib/call-action";
import { formatUnitPrice } from "@/lib/finance/investments";

const DECIMAL_RE = /^\d{1,12}(\.\d{1,6})?$/;

export interface PriceTarget {
  holdingId: string;
  label: string;
  price: string;
  priceOverride: boolean;
}

/** Set a hand-entered unit price for a manual holding, or go back to market quotes. */
export function PriceDialog({
  target,
  onOpenChange,
  currency,
}: {
  target: PriceTarget | null;
  onOpenChange: (o: boolean) => void;
  currency: string;
}) {
  return (
    <Dialog open={!!target} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        {target && <PriceForm key={target.holdingId} target={target} currency={currency} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PriceForm({ target, currency, onDone }: { target: PriceTarget; currency: string; onDone: () => void }) {
  const router = useRouter();
  const [price, setPrice] = useState(target.priceOverride ? target.price.replace(/\.?0+$/, "") : "");
  const [pending, startTransition] = useTransition();
  const valid = DECIMAL_RE.test(price);

  function save(value: string | null) {
    startTransition(async () => {
      const res = await callAction(() => setManualPriceAction({ holdingId: target.holdingId, price: value }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(value === null ? `${target.label} follows market quotes again.` : `${target.label} priced at ${formatUnitPrice(value, currency)}.`);
      router.refresh();
      onDone();
    });
  }

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending) save(price);
      }}
    >
      <DialogHeader>
        <DialogTitle>Price for {target.label}</DialogTitle>
        <DialogDescription>
          For securities without a market quote (private shares, CDs, delisted funds). A hand-entered price stays until you clear it.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="price-input">Unit price</Label>
        <Input
          id="price-input"
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value.trim().replace(/^\$/, ""))}
          placeholder={target.price.replace(/\.?0+$/, "")}
          className="num"
          autoFocus
          aria-invalid={price !== "" && !valid ? true : undefined}
        />
        <p className="text-xs text-muted-foreground">
          Current <span className="num">{formatUnitPrice(target.price, currency)}</span>
          {target.priceOverride ? " (entered by hand)" : " (market quote)"}
        </p>
      </div>
      <DialogFooter className="sm:justify-between">
        {target.priceOverride ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => save(null)}>
            Use market quotes
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid || pending}>
            {pending && <Spinner />} Save price
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
