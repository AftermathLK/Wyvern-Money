"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { deleteRefundAction, expectRefundAction } from "@/lib/actions/refunds";
import { callAction } from "@/lib/call-action";
import type { TxView } from "@/lib/data/transactions";
import { addDays, dayLabel, type ISODate } from "@/lib/dates";
import { refundEntryProblem } from "@/lib/finance/refunds";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";

/** Said once a refund isn't tracked any more; one still open can be put back as it was. */
export function stoppedTracking(r: { transactionId: string; status: string; amountCents: number; expectedBy: string; note: string | null }) {
  const again = async () => {
    const res = await callAction(() => expectRefundAction({ transactionId: r.transactionId, amountCents: r.amountCents, expectedBy: r.expectedBy, note: r.note ?? undefined }));
    if (res.ok) toast.success("Tracked again.");
    else toast.error(res.error);
  };
  toast.success("No longer tracked as a refund.", r.status === "open" ? { action: { label: "Undo", onClick: () => void again() } } : undefined);
}

/** Days after today a new refund is first expected by. */
const DEFAULT_DAYS = 14;

/** "Expect a refund…" on a charge: how much should come back, and by when. Edits an open one. */
export function RefundDialog({
  tx,
  today,
  open,
  onOpenChange,
}: {
  tx: Pick<TxView, "id" | "payee" | "amountCents" | "currency" | "date" | "refund">;
  today: ISODate;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const existing = tx.refund?.role === "charge" ? tx.refund : null;
  const [amount, setAmount] = useState(centsToDecimalString(existing?.amountCents ?? -tx.amountCents));
  const [date, setDate] = useState<string>(existing?.expectedBy ?? [addDays(today, DEFAULT_DAYS), tx.date].sort().at(-1)!);
  const [note, setNote] = useState(existing?.note ?? "");
  const [pending, startTransition] = useTransition();
  const cents = parseMoneyToCents(amount);
  const problem =
    cents === null ? { field: "amount", message: "Enter an amount like 24.99." } : refundEntryProblem({ amountCents: cents, expectedBy: date || "0000-00-00" }, tx);

  function save() {
    if (problem || cents === null) return;
    startTransition(async () => {
      const res = await callAction(() => expectRefundAction({ transactionId: tx.id, amountCents: cents, expectedBy: date, note: note.trim() || undefined }));
      if (res.ok) {
        toast.success(existing ? "Saved." : `Expecting ${formatCents(cents, { currency: tx.currency })} back by ${dayLabel(date, true)}.`);
        onOpenChange(false);
      } else toast.error(res.error);
    });
  }

  function remove() {
    if (!existing) return;
    startTransition(async () => {
      const res = await callAction(() => deleteRefundAction({ refundId: existing.id }));
      if (res.ok) {
        stoppedTracking({ transactionId: tx.id, ...existing });
        onOpenChange(false);
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{existing ? "Expected refund" : "Expect a refund"}</DialogTitle>
          <DialogDescription className="truncate">
            {tx.payee} · {formatCents(tx.amountCents, { currency: tx.currency })} on {dayLabel(tx.date, true)}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="refund-amount">Amount back</Label>
              <Input
                id="refund-amount"
                inputMode="decimal"
                className="num"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={problem?.field === "amount" || undefined}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="refund-date">Expected by</Label>
              <Input id="refund-date" type="date" value={date} min={tx.date} onChange={(e) => setDate(e.target.value)} aria-invalid={problem?.field === "date" || undefined} />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="refund-note">Note</Label>
            <Input id="refund-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Returned by mail, order 1234" />
          </div>
          <p className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {problem
              ? problem.message
              : "When money comes back to this account from the same place, or for this exact amount, it's suggested on the Refunds page for you to confirm. A day after this date it counts as late."}
          </p>
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {existing ? (
            <Button variant="ghost" className="text-destructive" onClick={remove} disabled={pending}>
              Stop tracking
            </Button>
          ) : (
            <Button variant="ghost" asChild>
              <Link href="/transactions/refunds">All refunds</Link>
            </Button>
          )}
          <Button onClick={save} disabled={pending || !!problem}>
            {pending && <Spinner />} {existing ? "Save" : "Expect it"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
