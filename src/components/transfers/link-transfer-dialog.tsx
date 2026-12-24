"use client";

import { ArrowLeftRight, Link2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { getLinkCandidatesAction, linkTransfersAction } from "@/lib/actions/transfers";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { TransferRowView } from "@/lib/data/transfers";
import { dayLabel } from "@/lib/dates";

type Candidates = { source: TransferRowView; candidates: (TransferRowView & { gap: number })[] };

/** Pick the other side of a transfer: same amount, opposite direction, another account you can edit. */
export function LinkTransferDialog({
  transactionId,
  open,
  onOpenChange,
}: {
  transactionId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [data, setData] = useState<Candidates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    let live = true;
    void callAction(() => getLinkCandidatesAction({ id: transactionId }), NO_ANSWER_READ).then((res) => {
      if (!live) return;
      if (res.ok) setData(res.data);
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [open, transactionId]);

  function link(otherId: string) {
    setBusyId(otherId);
    startTransition(async () => {
      const res = await callAction(() => linkTransfersAction({ a: transactionId, b: otherId }));
      setBusyId(null);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Linked as one transfer — neither side counts as spending or income now.");
      onOpenChange(false);
    });
  }

  const src = data?.source;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="size-4" /> Link the other side
          </DialogTitle>
          <DialogDescription>
            {src ? (
              <>
                <span className="text-foreground">{src.payee}</span> · {dayLabel(src.date, true)} · {src.accountName} ·{" "}
                <Money cents={src.amountCents} tone="flow" currency={src.currency} />
              </>
            ) : (
              "Finding the matching transaction…"
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="text-sm text-outflow">{error}</p>
        ) : !data ? (
          <div className="grid place-items-center py-8">
            <Spinner />
          </div>
        ) : data.candidates.length === 0 ? (
          <p className="rounded-lg border border-dashed border-hairline p-4 text-sm text-muted-foreground">
            Nothing in your other accounts has the opposite amount (
            <Money cents={-data.source.amountCents} currency={data.source.currency} />) within 45 days. If the other side is in an account Wyvern Money
            doesn’t track, use “Mark as transfer” instead.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Same amount the other way, in accounts you can edit — closest dates first.
            </p>
            <ul className="-mx-1 max-h-80 divide-y divide-hairline overflow-y-auto">
              {data.candidates.map((c) => (
                <li key={c.id} className="flex items-center gap-3 px-1 py-2">
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="truncate font-medium">{c.payee}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {dayLabel(c.date, true)} · {c.accountName} ·{" "}
                      <span className="num">{c.gap === 0 ? "same day" : `${c.gap} day${c.gap === 1 ? "" : "s"} apart`}</span>
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">{c.description}</div>
                  </div>
                  <Money cents={c.amountCents} tone="flow" currency={c.currency} className="shrink-0 text-sm" />
                  <Button size="sm" variant="outline" disabled={!!busyId} onClick={() => link(c.id)}>
                    {busyId === c.id ? <Spinner /> : <Link2 />} Link
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
