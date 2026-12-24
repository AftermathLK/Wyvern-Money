"use client";

import { LinkTransferDialog } from "@/components/transfers/link-transfer-dialog";
import { TaxLineDialog } from "@/components/taxes/tax-line-dialog";
import type { TransactionsPageData, TxAccountView } from "@/lib/data/transactions";
import type { SplitShares } from "@/lib/db/schema/types";
import type { ISODate, ISOMonth } from "@/lib/dates";
import { DeleteEntryDialog, EntryDialog } from "./entry-dialog";
import { HistoryDialog } from "./history-dialog";
import { HouseholdSplitDialog, type SplitMember } from "./household-split-dialog";
import { NotesDialog } from "./notes-dialog";
import { ReceiptsDialog } from "./receipts-dialog";
import { RefundDialog } from "./refund-dialog";
import { newerRow } from "./review-queue";
import type { DialogState, Row } from "./rows";
import { SplitDialog, SplitPartsDialog } from "./split-dialog";

/** The one dialog a row's menu, a cell or the bulk bar opened (the table and quick review share them). */
export function TransactionDialogs({
  dialog,
  onClose,
  data,
  rows,
  members,
  householdDefault,
  today,
  shownMonth,
  onBulkDone,
}: {
  dialog: DialogState;
  onClose: () => void;
  data: Pick<TransactionsPageData, "accounts" | "categoryOptions" | "categoryLabels">;
  /** The rows on screen: a dialog shows the newer of a row's copies (its latest receipts, the version to send back). */
  rows: Row[];
  members: SplitMember[];
  householdDefault: SplitShares;
  today: ISODate;
  /** The month the list shows (an entry added to another month says so); null when it spans months. */
  shownMonth: ISOMonth | null;
  /** After a household split ratio was set on several rows (clears the selection). */
  onBulkDone?: () => void;
}) {
  if (!dialog) return null;
  const close = (open: boolean) => !open && onClose();
  const latest = <T extends Row>(tx: T): Row => newerRow<Row>(rows.find((r) => r.id === tx.id), tx)!;
  switch (dialog.kind) {
    case "split":
      if (!dialog.tx.editable) return <SplitPartsDialog tx={latest(dialog.tx)} labels={data.categoryLabels} open onOpenChange={close} />;
      return <SplitDialog tx={latest(dialog.tx)} options={data.categoryOptions} labels={data.categoryLabels} open onOpenChange={close} />;
    case "household":
      return (
        <HouseholdSplitDialog
          ids={dialog.ids}
          members={members}
          initial={dialog.initial}
          householdDefault={householdDefault}
          open
          onOpenChange={close}
          onDone={dialog.ids.length > 1 ? onBulkDone : undefined}
        />
      );
    case "notes":
      return <NotesDialog tx={latest(dialog.tx)} open onOpenChange={close} />;
    case "receipts":
      return <ReceiptsDialog tx={latest(dialog.tx)} editable={dialog.tx.editable} open onOpenChange={close} />;
    case "tax":
      return <TaxLineDialog transactionId={dialog.tx.id} payee={dialog.tx.payee} tags={latest(dialog.tx).tags} open onOpenChange={close} />;
    case "link":
      return <LinkTransferDialog transactionId={dialog.tx.id} open onOpenChange={close} />;
    case "entry": {
      // Editing keeps the entry's own account in the picker even when it is hidden.
      const editingId = dialog.target.mode === "edit" ? dialog.target.tx.accountId : null;
      const shown = dialog.target.mode === "edit" ? dialog.target.tx : null;
      const target = shown ? { mode: "edit" as const, tx: newerRow(rows.find((r) => r.id === shown.id), shown)! } : dialog.target;
      const accounts: TxAccountView[] = data.accounts.filter((a) => a.accessLevel !== "viewer" && (!a.isHidden || a.id === editingId));
      return (
        <EntryDialog
          target={target}
          accounts={accounts}
          options={data.categoryOptions}
          labels={data.categoryLabels}
          today={today}
          shownMonth={shownMonth}
          onOpenChange={close}
        />
      );
    }
    case "refund":
      return <RefundDialog tx={dialog.tx} today={today} open onOpenChange={close} />;
    case "history":
      return <HistoryDialog tx={dialog.tx} open onOpenChange={close} />;
    case "delete":
      return <DeleteEntryDialog tx={latest(dialog.tx)} account={data.accounts.find((a) => a.id === dialog.tx.accountId)} onOpenChange={close} />;
  }
}
