"use client";

import { ArrowLeftRight, Ban, CheckCheck, Eye, History, Link2, MoreHorizontal, Paperclip, Pencil, ReceiptText, Scale, Scissors, Tags, Trash2, Undo2, Unlink } from "lucide-react";
import Link from "next/link";
import { FeeKindSub } from "@/components/reports/fee-kind-menu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { markReviewedAction, setExcludedAction, setTransferAction } from "@/lib/actions/transactions";
import { unlinkTransferAction } from "@/lib/actions/transfers";
import { callAction } from "@/lib/call-action";
import { feeTagChoice } from "@/lib/finance/fees";
import type { DialogState, Row } from "./rows";
import { useRunner } from "./use-runner";

/** A row's menu: every action the table offers on one transaction (view-only rows: an eye with its history). */
export function RowActions({
  row,
  onDialog,
  onChanged,
}: {
  row: Row;
  onDialog: (d: DialogState) => void;
  /** After an action from the menu itself succeeded (quick review reads a settled row again). */
  onChanged?: () => void;
}) {
  const runner = useRunner();
  const pending = runner.pending;
  const run: typeof runner.run = (fn, success) =>
    runner.run(async () => {
      const res = await callAction(fn);
      if (res.ok) onChanged?.();
      return res;
    }, success);
  if (!row.editable) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="View only: transaction history" className="text-muted-foreground">
            <Eye className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">View only</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onDialog({ kind: "history", tx: row })}>
            <History /> History
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Transaction actions" disabled={pending}>
          {pending ? <Spinner /> : <MoreHorizontal />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {row.isManual && (
          <>
            <DropdownMenuItem onSelect={() => onDialog({ kind: "entry", target: { mode: "edit", tx: row } })}>
              <Pencil /> Edit…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => onDialog({ kind: "split", tx: row })}>
          <Scissors /> {row.isSplit ? "Edit split…" : "Split…"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "household", ids: [row.id], initial: row.householdSplit })}>
          <Scale /> Household split ratio…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "notes", tx: row })}>
          <Tags /> Notes &amp; tags…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "receipts", tx: row })}>
          <Paperclip /> {row.receipts.length ? `Receipts (${row.receipts.length})…` : "Attach a receipt…"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onDialog({ kind: "tax", tx: row })}>
          <ReceiptText /> Tax line…
        </DropdownMenuItem>
        <FeeKindSub transactionId={row.id} value={feeTagChoice(row.tags) ?? "auto"} run={run} />
        {row.refund ? (
          row.refund.role === "charge" && row.refund.status === "open" ? (
            <DropdownMenuItem onSelect={() => onDialog({ kind: "refund", tx: row })}>
              <Undo2 /> Expected refund…
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem asChild>
              <Link href="/transactions/refunds">
                <Undo2 /> {row.refund.role === "deposit" ? "Settles a refund" : "Refund settled"}
              </Link>
            </DropdownMenuItem>
          )
        ) : (
          row.amountCents < 0 &&
          !row.isTransfer && (
            <DropdownMenuItem onSelect={() => onDialog({ kind: "refund", tx: row })}>
              <Undo2 /> Expect a refund…
            </DropdownMenuItem>
          )
        )}
        <DropdownMenuSeparator />
        {!row.hasTransferPair && !row.isSplit && row.status !== "pending" && (
          <DropdownMenuItem onSelect={() => onDialog({ kind: "link", tx: row })}>
            <Link2 /> Link to the other side…
          </DropdownMenuItem>
        )}
        {row.transferPartner && (
          <DropdownMenuItem onSelect={() => run(() => unlinkTransferAction({ id: row.id }), "Unlinked — neither side is a transfer now.")}>
            <Unlink /> Unlink from {row.transferPartner.accountName}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            run(
              () => setTransferAction({ id: row.id, isTransfer: !row.isTransfer }),
              row.isTransfer ? "Marked as not a transfer." : "Marked as transfer.",
            )
          }
        >
          <ArrowLeftRight /> {row.isTransfer ? "Not a transfer" : "Mark as transfer"}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run(() => setExcludedAction({ ids: [row.id], isExcluded: !row.isExcluded }))}>
          <Ban /> {row.isExcluded ? "Include in totals" : "Exclude from totals"}
        </DropdownMenuItem>
        {row.needsReview && (
          <DropdownMenuItem onSelect={() => run(() => markReviewedAction({ ids: [row.id] }))}>
            <CheckCheck /> Mark reviewed
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onDialog({ kind: "history", tx: row })}>
          <History /> History
        </DropdownMenuItem>
        {(row.isManual || (row.isEmailAlert && row.status !== "reconciled")) && !row.lockedThrough && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDialog({ kind: "delete", tx: row })}>
              <Trash2 /> Delete…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
