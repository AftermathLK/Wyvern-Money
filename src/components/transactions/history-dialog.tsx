"use client";

import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { loadTransactionHistoryAction } from "@/lib/actions/history";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { TransactionHistory } from "@/lib/data/history";
import type { TxView } from "@/lib/data/transactions";
import { dayLabel, formatDateTime } from "@/lib/dates";

/** Who or what changed a transaction, and when: newest first, one block per step. */
export function HistoryDialog({ tx, open, onOpenChange }: { tx: Pick<TxView, "id" | "payee">; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [state, setState] = useState<{ id: string; data: TransactionHistory | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void callAction(() => loadTransactionHistoryAction({ id: tx.id }), NO_ANSWER_READ).then((res) => {
      if (live) setState({ id: tx.id, data: res.ok ? res.data : null, error: res.ok ? null : res.error });
    });
    return () => {
      live = false;
    };
  }, [open, tx.id]);

  const current = state?.id === tx.id ? state : null;
  const data = current?.data ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>History</DialogTitle>
          <DialogDescription className="truncate">{tx.payee}</DialogDescription>
        </DialogHeader>
        {!current ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner /> Loading…
          </div>
        ) : current.error || !data ? (
          <p className="py-4 text-sm text-destructive">{current.error ?? "The history couldn't be loaded."}</p>
        ) : (
          <div className="grid gap-4 text-sm">
            {data.lockedThrough && (
              <p className="flex items-start gap-2 rounded-lg border border-hairline bg-muted/40 p-3 text-xs">
                <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  In the locked statement closing {dayLabel(data.lockedThrough, true)}: its amount, date and account stay as they are until that
                  statement is unlocked.
                </span>
              </p>
            )}
            {data.otherNames.map((n, i) => (
              <p key={i} className="rounded-lg border border-hairline bg-muted/40 p-3 text-xs break-words">
                {n.feed ? `${n.feed}, merged into this account,` : "Another feed merged into this account"} calls it “{n.description}” on {dayLabel(n.date, true)}. If those are two
                purchases, unmerging gives each its own.
              </p>
            ))}
            {data.groups.length === 0 ? (
              <p className="text-muted-foreground">No changes since it was added.</p>
            ) : (
              <ol className="grid gap-3">
                {data.groups.map((g, i) => (
                  <li key={`${g.at}-${i}`} className="grid gap-1 border-l-2 border-hairline pl-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{g.who}</span>
                      <time dateTime={g.at}>{formatDateTime(g.at)}</time>
                    </div>
                    {g.held && <p className="text-xs text-muted-foreground">Not applied: the transaction is in a locked statement.</p>}
                    <ul className="grid gap-0.5">
                      {g.lines.map((l, j) => (
                        <li key={j} className="min-w-0 break-words">
                          <span className="text-muted-foreground">{l.what}</span>
                          {l.from !== null || l.to !== null ? (
                            <>
                              {": "}
                              {l.from !== null && (
                                <>
                                  <span className="num line-through decoration-muted-foreground/60">{l.from}</span>
                                  {l.to !== null && " → "}
                                </>
                              )}
                              {l.to !== null && <span className="num">{l.to}</span>}
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            )}
            {data.more && <p className="text-xs text-muted-foreground">Older changes aren&apos;t shown.</p>}
            <p className="border-t border-hairline pt-3 text-xs text-muted-foreground">
              {data.added.how} · added {formatDateTime(data.added.at)}
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
