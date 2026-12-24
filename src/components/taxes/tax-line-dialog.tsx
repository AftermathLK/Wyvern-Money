"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { setTransactionTaxLineAction } from "@/lib/actions/taxes";
import { callAction } from "@/lib/call-action";
import { isTaxLine, taxLineFromTags, TAX_LINES } from "@/lib/finance/tax";
import { TaxLineSelect } from "./tax-line-select";

const FOLLOW = "category";
const NONE = "none";

/**
 * One transaction's own tax line (a `tax:` tag): a line, kept out, or following its category. Its
 * other tags are kept.
 */
export function TaxLineDialog({
  transactionId,
  payee,
  tags,
  open,
  onOpenChange,
}: {
  transactionId: string;
  payee: string;
  tags: readonly string[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const current = taxLineFromTags(tags);
  const [value, setValue] = useState<string>(current ?? FOLLOW);
  const [pending, startTransition] = useTransition();

  function save() {
    const taxLine = value === FOLLOW ? null : value === NONE ? "none" : isTaxLine(value) ? value : null;
    startTransition(async () => {
      const res = await callAction(() => setTransactionTaxLineAction({ transactionId, taxLine }));
      if (!res.ok) return void toast.error(res.error);
      toast.success(
        taxLine === null
          ? "Its category decides again."
          : taxLine === "none"
            ? "Kept out of the tax summary."
            : `Counted under ${TAX_LINES[taxLine].label}.`,
      );
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tax line</DialogTitle>
          <DialogDescription className="truncate">{payee}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <TaxLineSelect
            value={value}
            onChange={setValue}
            ariaLabel="Tax line"
            size="default"
            className="w-full"
            extras={[
              { value: FOLLOW, label: "As its category says" },
              { value: NONE, label: "Not on a tax line" },
            ]}
          />
          <p className="text-xs text-muted-foreground">
            Overrides the category for this transaction only, and counts it even if it&apos;s a transfer (an IRA contribution,
            an estimated tax payment). Saved as a <span className="font-mono">tax:</span> tag.
          </p>
        </div>
        <DialogFooter>
          <Button onClick={save} disabled={pending || value === (current ?? FOLLOW)}>
            {pending && <Spinner />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
