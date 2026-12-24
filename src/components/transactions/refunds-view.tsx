"use client";

import { CircleCheck, Clock, MoreHorizontal, TriangleAlert, Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { cancelRefundAction, confirmRefundAction, deleteRefundAction, markRefundReceivedAction, reopenRefundAction } from "@/lib/actions/refunds";
import { callAction } from "@/lib/call-action";
import type { RefundsData, RefundView } from "@/lib/data/refunds";
import { dayLabel, diffDays, type ISODate } from "@/lib/dates";
import { centsToDecimalString, formatCents, parseMoneyToCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { RefundDialog, stoppedTracking } from "./refund-dialog";
import { useRunner } from "./use-runner";

type Dialogs = { kind: "edit"; r: RefundView } | { kind: "byHand"; r: RefundView } | null;

/** Transactions → Refunds: what's still expected (with the deposits that may be it), then what's settled. */
export function RefundsView({ data, today }: { data: RefundsData; today: ISODate }) {
  const [dialog, setDialog] = useState<Dialogs>(null);
  /** One sum per currency. */
  const expected = new Map<string, number>();
  for (const r of data.open) expected.set(r.charge.currency, (expected.get(r.charge.currency) ?? 0) + r.amountCents);

  if (!data.open.length && !data.done.length) {
    return (
      <Empty className="border border-dashed border-hairline">
        <EmptyHeader>
          <EmptyTitle>No refunds expected</EmptyTitle>
          <EmptyDescription>
            Returned something? Open the charge&apos;s menu on Transactions and pick <strong>Expect a refund…</strong>. When money comes back, it&apos;s
            suggested here for you to confirm.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid gap-4">
      {data.open.length > 0 && (
        <Card className="gap-3">
          <CardHeader>
            <CardTitle>Expected</CardTitle>
            <CardDescription>
              {data.open.length} refund{data.open.length === 1 ? "" : "s"}, {[...expected].map(([currency, cents]) => formatCents(cents, { currency })).join(" and ")} in all. A deposit back to the same
              account, from the same place or for the exact amount, shows up under its refund.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 [&>*]:min-w-0">
            {data.open.map((r) => (
              <OpenRefund key={r.id} r={r} today={today} onDialog={setDialog} />
            ))}
          </CardContent>
        </Card>
      )}
      {data.done.length > 0 && (
        <Card className="gap-3">
          <CardHeader>
            <CardTitle>Settled</CardTitle>
            <CardDescription>Back, or no longer expected, over the last year.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 [&>*]:min-w-0">
            {data.done.map((r) => (
              <DoneRefund key={r.id} r={r} />
            ))}
          </CardContent>
        </Card>
      )}
      {dialog?.kind === "edit" && (
        <RefundDialog
          tx={{
            id: dialog.r.charge.id,
            payee: dialog.r.charge.payee,
            amountCents: dialog.r.charge.amountCents,
            currency: dialog.r.charge.currency,
            date: dialog.r.charge.date,
            refund: { id: dialog.r.id, status: dialog.r.status, role: "charge", amountCents: dialog.r.amountCents, expectedBy: dialog.r.expectedBy, note: dialog.r.note },
          }}
          today={today}
          open
          onOpenChange={(o) => !o && setDialog(null)}
        />
      )}
      {dialog?.kind === "byHand" && <ByHandDialog r={dialog.r} today={today} onClose={() => setDialog(null)} />}
    </div>
  );
}

function ChargeLine({ r }: { r: RefundView }) {
  return (
    <div className="min-w-0">
      <div className="truncate font-medium" title={r.charge.payee}>
        {r.charge.payee}
      </div>
      <div className="truncate text-xs text-muted-foreground">
        <Money cents={r.charge.amountCents} currency={r.charge.currency} /> on {dayLabel(r.charge.date, true)} · {r.charge.accountName}
        {r.note ? ` · ${r.note}` : ""}
      </div>
    </div>
  );
}

function OpenRefund({ r, today, onDialog }: { r: RefundView; today: ISODate; onDialog: (d: Dialogs) => void }) {
  const { pending, run } = useRunner();
  const days = diffDays(r.expectedBy, today);
  const due = r.late ? `${-days} day${days === -1 ? "" : "s"} late` : days === 0 ? "due today" : `due in ${days} day${days === 1 ? "" : "s"}`;
  return (
    <div className="grid gap-3 rounded-lg border border-hairline px-3 py-3 [&>*]:min-w-0">
      <div className="flex items-start justify-between gap-3">
        <ChargeLine r={r} />
        <div className="flex shrink-0 items-start gap-1">
          <div className="text-right">
            <Money cents={r.amountCents} currency={r.charge.currency} className="font-medium" />
            <div className={cn("flex items-center justify-end gap-1 whitespace-nowrap text-xs", r.late && !r.suggestions.length ? "text-warning" : "text-muted-foreground")}>
              {r.late && !r.suggestions.length ? <TriangleAlert className="size-3" aria-hidden /> : <Clock className="size-3" aria-hidden />}
              by {dayLabel(r.expectedBy)}, {due}
            </div>
          </div>
          {r.editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Refund actions" disabled={pending}>
                  {pending ? <Spinner /> : <MoreHorizontal />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onSelect={() => onDialog({ kind: "edit", r })}>Change amount or date…</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onDialog({ kind: "byHand", r })}>Got it back another way…</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => run(() => cancelRefundAction({ refundId: r.id }), "No longer expected.")}>No longer expected</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => run(() => deleteRefundAction({ refundId: r.id }), () => stoppedTracking({ transactionId: r.charge.id, ...r }))}>
                  Stop tracking
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {r.suggestions.length > 0 && (
        <div className="grid gap-1.5 rounded-md bg-inflow-muted/40 px-3 py-2 [&>*]:min-w-0">
          <div className="text-xs font-medium">May have come back</div>
          {r.suggestions.map((s) => (
            <div key={s.transactionId} className="flex items-center justify-between gap-3 text-sm">
              <div className="min-w-0">
                <div className="truncate">{s.payee}</div>
                <div className="text-xs text-muted-foreground">
                  {dayLabel(s.date, true)}
                  {s.exact ? " · the exact amount" : ""}
                  {s.sameMerchant ? " · same merchant" : ""}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Money cents={s.amountCents} currency={r.charge.currency} tone="flow" />
                {r.editable && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() => run(() => confirmRefundAction({ refundId: r.id, depositId: s.transactionId }), "Refund confirmed.")}
                  >
                    This is it
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DoneRefund({ r }: { r: RefundView }) {
  const { pending, run } = useRunner();
  const back = r.status === "received";
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg px-1 py-1.5">
      <div className="flex min-w-0 items-start gap-2">
        {back ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-inflow" aria-label="Back:" /> : <Undo2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Dropped:" />}
        <ChargeLine r={r} />
      </div>
      <div className="flex shrink-0 items-start gap-1">
        <div className="text-right text-sm">
          {back && r.received ? (
            <>
              <Money cents={r.received.cents} currency={r.charge.currency} tone="flow" />
              <div className="text-xs text-muted-foreground">
                {r.received.date ? dayLabel(r.received.date, true) : ""}
                {r.received.transactionId ? "" : " · by hand"}
                {r.received.cents < r.amountCents ? ` · of ${formatCents(r.amountCents, { currency: r.charge.currency })}` : ""}
              </div>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">No longer expected</span>
          )}
        </div>
        {r.editable && (
          <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(() => reopenRefundAction({ refundId: r.id }), "Expected again.")}>
            Reopen
          </Button>
        )}
      </div>
    </div>
  );
}

function ByHandDialog({ r, today, onClose }: { r: RefundView; today: ISODate; onClose: () => void }) {
  const [amount, setAmount] = useState(centsToDecimalString(r.amountCents));
  const [date, setDate] = useState<string>(today);
  const [pending, startTransition] = useTransition();
  const cents = parseMoneyToCents(amount);
  const problem =
    cents === null || cents <= 0
      ? "Enter the amount you got back."
      : cents > -r.charge.amountCents
        ? "A refund can't be more than the charge."
        : !date || date < r.charge.date
          ? "The date can't be before the charge."
          : date > today
            ? "The date can't be in the future."
            : null;
  function save() {
    if (problem || cents === null) return;
    startTransition(async () => {
      const res = await callAction(() => markRefundReceivedAction({ refundId: r.id, amountCents: cents, date }));
      if (res.ok) {
        toast.success("Marked as back.");
        onClose();
      } else toast.error(res.error);
    });
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Got it back another way</DialogTitle>
          <DialogDescription>
            Cash, store credit or another account: nothing here moves money, it only closes the refund for {r.charge.payee}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="byhand-amount">Amount</Label>
            <Input id="byhand-amount" inputMode="decimal" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="byhand-date">On</Label>
            <Input id="byhand-date" type="date" value={date} min={r.charge.date} max={today} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        {problem && <p className="text-xs text-destructive">{problem}</p>}
        <DialogFooter>
          <Button onClick={save} disabled={pending || !!problem}>
            {pending && <Spinner />} Mark as back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
