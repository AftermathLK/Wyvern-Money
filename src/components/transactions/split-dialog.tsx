"use client";

import { Plus, Scissors, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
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
import { Spinner } from "@/components/ui/spinner";
import { saveSplitsAction } from "@/lib/actions/transactions";
import { callAction } from "@/lib/call-action";
import type { CategoryOption, TxView } from "@/lib/data/transactions";
import { versionShown } from "@/lib/finance/row-version";
import { allocateCents, centsToDecimalString, parseMoneyToCents, sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "./category-picker";

interface Part {
  key: number;
  categoryId: string | null;
  amount: string;
  memo: string;
}

let seq = 0;
const part = (categoryId: string | null, cents: number | null, memo = ""): Part => ({
  key: ++seq,
  categoryId,
  amount: cents === null ? "" : centsToDecimalString(cents),
  memo,
});

function SplitHeader({ tx, title }: { tx: TxView; title: string }) {
  return (
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2">
        <Scissors className="size-4" /> {title}
      </DialogTitle>
      <DialogDescription className="flex flex-wrap items-center gap-x-2">
        <span className="truncate">{tx.payee}</span>·
        <Money cents={tx.amountCents} currency={tx.currency} tone="flow" />
      </DialogDescription>
    </DialogHeader>
  );
}

/** The parts of a split, for someone who may only look at the account. */
export function SplitPartsDialog({ tx, labels, open, onOpenChange }: { tx: TxView; labels: Record<string, string>; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <SplitHeader tx={tx} title="Split transaction" />
        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {tx.splits.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{s.categoryId ? (labels[s.categoryId] ?? "Category") : "Uncategorized"}</span>
                {s.memo && <span className="block text-xs break-words text-muted-foreground">{s.memo}</span>}
              </span>
              <Money cents={s.amountCents} currency={tx.currency} tone="flow" />
            </li>
          ))}
        </ul>
        <p className="text-[11px] text-muted-foreground">You can view this account but not change it, so the split is only shown here.</p>
      </DialogContent>
    </Dialog>
  );
}

/** Split a transaction into category parts that must sum EXACTLY to the parent (integer cents). */
export function SplitDialog({
  tx,
  options,
  labels,
  open,
  onOpenChange,
}: {
  tx: TxView;
  options: CategoryOption[];
  labels: Record<string, string>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const sign = tx.amountCents < 0 ? -1 : 1;
  const total = Math.abs(tx.amountCents);
  const [parts, setParts] = useState<Part[]>(() =>
    tx.isSplit && tx.splits.length
      ? tx.splits.map((s) => part(s.categoryId, Math.abs(s.amountCents), s.memo ?? ""))
      : [part(tx.categoryId, total), part(null, null)],
  );
  const [began] = useState(tx);
  const [pending, startTransition] = useTransition();

  const cents = parts.map((p) => parseMoneyToCents(p.amount || "0"));
  const invalid = cents.some((c) => c === null || c <= 0);
  const allocated = invalid ? 0 : sumCents(cents as number[]);
  const remaining = total - allocated;
  const canSave = parts.length >= 2 && !invalid && remaining === 0;

  function update(key: number, patch: Partial<Part>) {
    setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  }

  function splitEvenly() {
    const shares = allocateCents(total, parts.map(() => 1));
    setParts((ps) => ps.map((p, i) => ({ ...p, amount: centsToDecimalString(shares[i]) })));
  }

  function fillRemaining(key: number) {
    const others = sumCents(parts.filter((p) => p.key !== key).map((p) => parseMoneyToCents(p.amount || "0") ?? 0));
    if (total - others > 0) update(key, { amount: centsToDecimalString(total - others) });
  }

  function save(remove = false) {
    startTransition(async () => {
      const res = await callAction(() => saveSplitsAction({
        id: tx.id,
        version: versionShown(began, tx, (r) => [r.amountCents, r.categoryId, r.splits.map((s) => [s.categoryId, s.amountCents, s.memo])]),
        parts: remove
          ? []
          : parts.map((p, i) => ({ categoryId: p.categoryId, amountCents: sign * (cents[i] as number), memo: p.memo || null })),
      }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(remove ? "Split removed." : `Split into ${parts.length} parts.`);
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <SplitHeader tx={tx} title="Split transaction" />

        <ul className="grid gap-2">
          {parts.map((p, i) => (
            <li key={p.key} className="grid grid-cols-[minmax(0,1fr)_7.5rem_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7.5rem_auto]">
              <CategoryPicker options={options} value={p.categoryId} onChange={(id) => update(p.key, { categoryId: id })}>
                <Button variant="outline" size="sm" className="justify-start truncate font-normal">
                  {p.categoryId ? (labels[p.categoryId] ?? "Category") : <span className="text-muted-foreground">Category…</span>}
                </Button>
              </CategoryPicker>
              <Input
                value={p.memo}
                onChange={(e) => update(p.key, { memo: e.target.value })}
                placeholder="Memo"
                className="hidden h-7 sm:block"
                maxLength={200}
              />
              <Input
                value={p.amount}
                inputMode="decimal"
                onChange={(e) => update(p.key, { amount: e.target.value })}
                onDoubleClick={() => fillRemaining(p.key)}
                placeholder="0.00"
                aria-label={`Part ${i + 1} amount`}
                className={cn("num h-7 text-right", cents[i] === null && "border-destructive")}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Remove part"
                disabled={parts.length <= 2}
                onClick={() => setParts((ps) => ps.filter((x) => x.key !== p.key))}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setParts((ps) => [...ps, part(null, null)])} disabled={parts.length >= 50}>
            <Plus /> Add part
          </Button>
          <Button variant="ghost" size="sm" onClick={splitEvenly}>
            Split evenly
          </Button>
          <div className="ml-auto text-right text-sm">
            <span className="text-muted-foreground">Remaining </span>
            <span className={cn("num font-medium", remaining === 0 ? "text-inflow" : "text-warning")}>
              {invalid ? "—" : centsToDecimalString(remaining)}
            </span>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Enter positive amounts; the transaction’s sign is applied. Double-click an amount to fill the remainder. Parts must add
          up to the cent.
        </p>

        <DialogFooter className="sm:justify-between">
          {tx.isSplit ? (
            <Button variant="ghost" className="text-destructive" disabled={pending} onClick={() => save(true)}>
              Remove split
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={() => save(false)} disabled={!canSave || pending}>
            {pending && <Spinner />} Save split
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
