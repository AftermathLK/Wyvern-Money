"use client";

import { ArrowLeftRight, Ban, CircleDot, Lock, Mail, NotebookPen, Paperclip, PencilLine, Scale, Scissors, Sparkles, Undo2 } from "lucide-react";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { updateTransactionAction } from "@/lib/actions/transactions";
import type { TransactionsPageData } from "@/lib/data/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import { dayLabel, formatDateShort } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "./category-picker";
import type { SplitMember } from "./household-split-dialog";
import type { Row } from "./rows";
import { useRunner } from "./use-runner";

/** Columns that only fit on wider tables (container queries on the table wrapper). */
export const COLUMN_VISIBILITY: Record<string, string> = {
  date: "hidden @2xl:table-cell",
  category: "hidden @2xl:table-cell",
  account: "hidden @5xl:table-cell",
};

export function PayeeCell({ row, onReceipts }: { row: Row; onReceipts: (row: Row) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.payee);
  const { pending, run } = useRunner();

  function commit() {
    setEditing(false);
    const next = value.trim();
    if (!next || next === row.payee) {
      setValue(row.payee);
      return;
    }
    run(() => updateTransactionAction({ id: row.id, payee: next }));
  }

  return (
    <div className="min-w-0">
      {editing ? (
        <Input
          autoFocus
          value={value}
          maxLength={120}
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setValue(row.payee);
              setEditing(false);
            }
          }}
          className="h-7"
          aria-label="Payee"
        />
      ) : (
        <button
          type="button"
          disabled={!row.editable}
          onClick={() => {
            setValue(row.payee);
            setEditing(true);
          }}
          className={cn(
            "flex max-w-full items-center gap-1.5 truncate rounded text-left text-sm font-medium",
            row.editable && "hover:text-networth",
            row.isExcluded && "text-muted-foreground line-through",
          )}
          title={row.editable ? "Click to rename" : undefined}
        >
          <span className="truncate">{pending ? value : row.payee}</span>
          {pending && <Spinner className="size-3" />}
        </button>
      )}
      <div className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
        {row.isManual ? (
          <span className="flex shrink-0 items-center gap-1">
            <PencilLine className="size-3" /> Entered by hand
          </span>
        ) : row.isEmailAlert ? (
          <span className="flex min-w-0 items-center gap-1" title={row.status === "reconciled" ? "From an email alert, confirmed by a statement" : "From an email alert"}>
            <Mail className="size-3 shrink-0" />
            <span className="truncate font-mono text-[11px]">{row.rawDescription}</span>
          </span>
        ) : (
          <span className="truncate font-mono text-[11px]">{row.rawDescription}</span>
        )}
        <span className="shrink-0 @5xl:hidden">· {row.accountName}</span>
        {row.lockedThrough && (
          <span className="flex shrink-0 items-center" title={`In the locked statement closing ${dayLabel(row.lockedThrough, true)}`}>
            <Lock className="size-3" aria-label={`Locked in the statement closing ${dayLabel(row.lockedThrough, true)}`} />
          </span>
        )}
        {row.notes && (
          <Tooltip>
            <TooltipTrigger asChild>
              <NotebookPen className="size-3 shrink-0" />
            </TooltipTrigger>
            <TooltipContent className="max-w-64 whitespace-pre-wrap">{row.notes}</TooltipContent>
          </Tooltip>
        )}
        {row.receipts.length > 0 && (
          <button
            type="button"
            onClick={() => onReceipts(row)}
            className="flex shrink-0 items-center gap-0.5 rounded hover:text-foreground"
            aria-label={row.receipts.length === 1 ? "1 receipt" : `${row.receipts.length} receipts`}
            title={row.receipts.length === 1 ? row.receipts[0].fileName : `${row.receipts.length} receipts`}
          >
            <Paperclip className="size-3" />
            {row.receipts.length > 1 && <span className="num text-[10px]">{row.receipts.length}</span>}
          </button>
        )}
        {row.refund && (
          <span
            className="flex shrink-0 items-center gap-0.5"
            title={
              row.refund.role === "deposit"
                ? "This deposit settles an expected refund"
                : row.refund.status === "open"
                  ? "A refund is expected for this charge"
                  : row.refund.status === "received"
                    ? "Its refund came back"
                    : "A refund was expected, then dropped"
            }
          >
            <Undo2 className="size-3" />
            <span className="text-[10px]">
              {row.refund.role === "deposit" ? "Refund" : row.refund.status === "open" ? "Refund due" : row.refund.status === "received" ? "Refunded" : ""}
            </span>
          </span>
        )}
        {row.tags.map((t) => (
          <span key={t} className="hidden rounded bg-muted px-1 text-[10px] sm:inline">
            #{t}
          </span>
        ))}
      </div>
    </div>
  );
}

export function CategoryCell({
  row,
  data,
  onSplit,
}: {
  row: Row;
  data: Pick<TransactionsPageData, "categoryOptions" | "categoryLabels">;
  onSplit: (row: Row) => void;
}) {
  const { pending, run } = useRunner();

  if (row.isSplit) {
    return (
      <Button variant="ghost" size="sm" className="h-7 gap-1.5 px-2 font-normal" onClick={() => onSplit(row)}>
        <Scissors className="size-3.5 text-networth" />
        Split · {row.splits.length}
      </Button>
    );
  }
  if (row.isTransfer) {
    const p = row.transferPartner;
    const hint = p
      ? `Linked with ${formatDateShort(p.date)} in ${p.accountName}`
      : row.hasTransferPair
        ? "The other side is in an account you can't see"
        : "Not linked to the other side yet — use the row menu to link it";
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex min-w-0 items-center gap-1.5 px-2 text-sm text-muted-foreground">
            <ArrowLeftRight className="size-3.5 shrink-0" />
            <span className="truncate">{p ? `Transfer · ${p.accountName}` : "Transfer"}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
    );
  }
  const label = row.categoryId ? (data.categoryLabels[row.categoryId] ?? "Unknown") : null;
  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      disabled={!row.editable}
      className={cn(
        "h-7 max-w-full justify-start gap-1.5 px-2 font-normal disabled:opacity-100",
        !label && "text-warning",
        row.needsReview && "ring-1 ring-warning/40",
      )}
    >
      {pending ? (
        <Spinner className="size-3" />
      ) : row.needsReview && row.categorizedBy === "ai" && label ? (
        <Sparkles className="size-3 text-networth" aria-label="Suggested by AI — mark reviewed to accept" />
      ) : (
        row.needsReview && <CircleDot className="size-3 text-warning" />
      )}
      <span className="truncate">{label ?? "Uncategorized"}</span>
    </Button>
  );
  return (
    <CategoryPicker
      options={data.categoryOptions}
      value={row.categoryId}
      disabled={!row.editable}
      onChange={(id) => run(() => updateTransactionAction({ id: row.id, categoryId: id }))}
    >
      {trigger}
    </CategoryPicker>
  );
}

function shareLabel(shares: SplitShares, members: SplitMember[]) {
  return members
    .filter((m) => shares[m.id])
    .map((m) => `${m.displayName.split(" ")[0]} ${(shares[m.id] / 100).toFixed(0)}%`)
    .join(" · ");
}

/** The amount, with marks for a custom household split ratio and for rows left out of totals. */
export function AmountCell({ row: r, members }: { row: Row; members: SplitMember[] }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      {r.householdSplit && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Scale className="size-3.5 text-networth" aria-label="Custom split ratio" />
          </TooltipTrigger>
          <TooltipContent>{shareLabel(r.householdSplit, members)}</TooltipContent>
        </Tooltip>
      )}
      {r.isExcluded && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Ban className="size-3.5 text-muted-foreground" aria-label="Excluded" />
          </TooltipTrigger>
          <TooltipContent>Excluded from totals</TooltipContent>
        </Tooltip>
      )}
      <Money
        cents={r.amountCents}
        currency={r.currency}
        tone={r.isTransfer || r.isExcluded ? "plain" : "flow"}
        className={cn("text-sm font-medium", (r.isTransfer || r.isExcluded) && "text-muted-foreground")}
      />
    </div>
  );
}
