"use client";

import { ArrowDownLeft, ArrowUpRight, ChevronDown, CircleDashed } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  addTransactionAction,
  deleteManualTransactionAction,
  updateManualTransactionAction,
  type EntryResult,
} from "@/lib/actions/manual-transactions";
import { setMonthAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { CategoryOption, TxAccountView, TxView } from "@/lib/data/transactions";
import { dayLabel, formatDateShort, formatMonthLabel, type ISODate, type ISOMonth } from "@/lib/dates";
import { versionShown } from "@/lib/finance/row-version";
import { entryAmountCents, entryDateProblem, type EntryDirection } from "@/lib/finance/entry-input";
import { centsToDecimalString, formatCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";
import { cn } from "@/lib/utils";
import { CategoryPicker } from "./category-picker";

/** The account the last entry went to, offered first next time (this browser only). */
const LAST_ACCOUNT_KEY = "dm.entry-account";

export type EntryTarget = { mode: "add"; accountId?: string } | { mode: "edit"; tx: TxView };

function balanceHint(account: TxAccountView | undefined) {
  if (!account) return null;
  if (account.entriesMoveBalance) return "Moves this account's balance from that day on.";
  if (account.provider === "manual") return "This account's value is set by hand: the entry doesn't change it.";
  return "The bank reports this account's balance: the entry doesn't change it.";
}

/** The toast's button outlives the form, so it calls the action directly (no transition of the closed form). */
function showMonth(month: ISOMonth) {
  void callAction(() => setMonthAction(month), NO_ANSWER_READ).then((res) => {
    if (!res.ok) toast.error(res.error);
  });
}

/** Toast after a save: what happened to the balance, and a way to the entry's month. */
function announce(
  verb: string,
  res: EntryResult,
  account: TxAccountView | undefined,
  shownMonth: ISOMonth | null,
) {
  let message = verb;
  if (res.balanceCents !== null && account) {
    message = res.countedOn
      ? `${verb} The balance recorded on ${formatDateShort(res.countedOn)} already counts it.`
      : `${verb} ${account.name} is now ${formatCents(res.balanceCents, { currency: account.currency })}.`;
  }
  const month = res.date.slice(0, 7);
  toast.success(
    message,
    month !== shownMonth
      ? { duration: 10_000, action: { label: `Show ${formatMonthLabel(month)}`, onClick: () => showMonth(month) } }
      : undefined,
  );
}

/** Closing a form whose save was refused reads the page again: it was shown something out of date (a lost answer: `ReadAgainOnClose`). */
function useCheckOnClose(onOpenChange: (open: boolean) => void) {
  const router = useRouter();
  const failed = useRef(false);
  return {
    onFailed: () => {
      failed.current = true;
    },
    onOpenChange: (open: boolean) => {
      if (!open && failed.current) router.refresh();
      onOpenChange(open);
    },
  };
}

export function EntryDialog({
  target,
  accounts,
  options,
  labels,
  today,
  shownMonth,
  onOpenChange,
}: {
  target: EntryTarget;
  /** Accounts the caller can edit (the entry's own account included when editing). */
  accounts: TxAccountView[];
  options: CategoryOption[];
  labels: Record<string, string>;
  today: ISODate;
  /** The month on screen (null while searching): a save elsewhere offers to go there. */
  shownMonth: ISOMonth | null;
  onOpenChange: (open: boolean) => void;
}) {
  const check = useCheckOnClose(onOpenChange);
  return (
    <Dialog open onOpenChange={check.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <EntryForm
          target={target}
          accounts={accounts}
          options={options}
          labels={labels}
          today={today}
          shownMonth={shownMonth}
          onFailed={check.onFailed}
          onDone={() => check.onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function initialAccount(target: EntryTarget, accounts: TxAccountView[]): string {
  if (target.mode === "edit") return target.tx.accountId;
  const known = (id: string | null | undefined) => !!id && accounts.some((a) => a.id === id);
  if (known(target.accountId)) return target.accountId!;
  let last: string | null = null;
  try {
    if (typeof window !== "undefined") last = window.localStorage.getItem(LAST_ACCOUNT_KEY);
  } catch {
    // Storage blocked: no default.
  }
  return known(last) ? last! : "";
}

function EntryForm({
  target,
  accounts,
  options,
  labels,
  today,
  shownMonth,
  onFailed,
  onDone,
}: {
  target: EntryTarget;
  accounts: TxAccountView[];
  options: CategoryOption[];
  labels: Record<string, string>;
  today: ISODate;
  shownMonth: ISOMonth | null;
  onFailed: () => void;
  onDone: () => void;
}) {
  const tx = target.mode === "edit" ? target.tx : null;
  const [accountId, setAccountId] = useState(() => initialAccount(target, accounts));
  const [direction, setDirection] = useState<EntryDirection>(tx && tx.amountCents > 0 ? "in" : "out");
  const [amount, setAmount] = useState(tx ? centsToDecimalString(Math.abs(tx.amountCents)) : "");
  const [date, setDate] = useState(tx?.date ?? today);
  const [payee, setPayee] = useState(tx?.payee ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(tx?.categoryId ?? null);
  const [notes, setNotes] = useState(tx?.notes ?? "");
  // Kept while the form is open: Add pressed again after a lost answer finds the entry instead of adding a second one.
  const [entryId] = useState(randomId);
  const [began] = useState(tx);
  const [pending, startTransition] = useTransition();

  const account = accounts.find((a) => a.id === accountId);
  const split = !!tx?.isSplit;
  const locked = !!tx?.lockedThrough;
  const cents = entryAmountCents(amount, direction);
  const dateProblem = entryDateProblem(date, today);
  const valid = !!account && cents !== null && !dateProblem && payee.trim().length > 0;
  const categoryLabel = categoryId ? (labels[categoryId] ?? options.find((o) => o.id === categoryId)?.name ?? "Category") : null;

  function submit() {
    const input = { accountId, date, amount, direction, payee, categoryId, notes: notes.trim() || null };
    startTransition(async () => {
      const res = tx
        ? await callAction(
            () => updateManualTransactionAction({ id: tx.id, version: versionShown(began ?? tx, tx, (r) => [r.accountId, r.amountCents, r.date, r.payee, r.categoryId, r.notes, r.isSplit]), ...input }),
            "No answer from the server, so your change may or may not be saved. Press Save again when you're back online: if it then says the transaction changed, it was saved.",
          )
        : await callAction(
            () => addTransactionAction({ entryId, ...input }),
            "No answer from the server, so this may or may not be saved. Press Add again when you're back online: it won't be added twice.",
          );
      if (!res.ok) {
        if (!res.lost) onFailed();
        toast.error(res.error, { duration: 10_000 });
        return;
      }
      try {
        window.localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
      } catch {
        // Storage blocked: nothing to remember.
      }
      announce(tx ? "Saved." : "Added.", res.data, account, shownMonth);
      onDone();
    });
  }

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending) submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{tx ? "Edit transaction" : "Add a transaction"}</DialogTitle>
        <DialogDescription>
          {locked
            ? "In a locked statement, so its amount, date and account stay. The rest can change."
            : tx
            ? "Entered by hand, so everything can change. It counts in budgets and reports like any other."
            : "Cash spending, a purchase the bank feed missed, a correction. It counts in budgets and reports like any other."}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="entry-account">Account</Label>
          <Select value={accountId} onValueChange={setAccountId} disabled={locked}>
            <SelectTrigger id="entry-account" className="w-full">
              <SelectValue placeholder="Choose an account" />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {account && <p className="text-xs text-muted-foreground">{balanceHint(account)}</p>}
        </div>

        <ToggleGroup
          type="single"
          variant="outline"
          value={direction}
          onValueChange={(v) => v && setDirection(v as EntryDirection)}
          disabled={split || locked}
          aria-label="Direction"
          className="w-full"
        >
          <ToggleGroupItem value="out" className="flex-1 gap-1.5">
            <ArrowUpRight className="text-outflow" /> Money out
          </ToggleGroupItem>
          <ToggleGroupItem value="in" className="flex-1 gap-1.5">
            <ArrowDownLeft className="text-inflow" /> Money in
          </ToggleGroupItem>
        </ToggleGroup>

        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="entry-amount">Amount</Label>
            <Input
              id="entry-amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              className="num"
              disabled={split || locked}
              autoFocus={!tx}
              aria-invalid={amount.trim() !== "" && cents === null ? true : undefined}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="entry-date">Date</Label>
            <Input
              id="entry-date"
              type="date"
              value={date}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              className="num"
              disabled={locked}
              aria-invalid={dateProblem ? true : undefined}
            />
          </div>
        </div>
        {locked ? (
          <p className="-mt-2 text-xs text-muted-foreground">
            In the locked statement closing {dayLabel(tx!.lockedThrough!, true)}: its account, amount and date stay as they are until it&apos;s unlocked.
          </p>
        ) : split ? (
          <p className="-mt-2 text-xs text-muted-foreground">Split into {tx?.splits.length} parts: remove the split to change the amount.</p>
        ) : (
          amount.trim() !== "" &&
          cents === null && <p className="-mt-2 text-xs text-destructive">Enter an amount above zero, like 12.50.</p>
        )}
        {dateProblem && date !== "" && <p className="-mt-2 text-xs text-destructive">{dateProblem}</p>}

        <div className="grid gap-2">
          <Label htmlFor="entry-payee">Payee</Label>
          <Input
            id="entry-payee"
            value={payee}
            onChange={(e) => setPayee(e.target.value)}
            maxLength={120}
            autoComplete="off"
            placeholder={direction === "out" ? "Who was paid, e.g. Farmers market" : "Who paid, e.g. Garage sale"}
          />
        </div>

        <div className="grid gap-2">
          <Label>Category</Label>
          {split ? (
            <p className="text-sm text-muted-foreground">Set on each part of the split.</p>
          ) : (
            <CategoryPicker options={options} value={categoryId} onChange={setCategoryId} noneLabel="No category yet">
              <Button type="button" variant="outline" className={cn("w-full justify-between font-normal", !categoryLabel && "text-muted-foreground")}>
                <span className="flex min-w-0 items-center gap-2">
                  {!categoryLabel && <CircleDashed className="size-4" />}
                  <span className="truncate">{categoryLabel ?? (tx ? "Uncategorized" : "Pick one, or let your rules decide")}</span>
                </span>
                <ChevronDown className="size-4 opacity-50" />
              </Button>
            </CategoryPicker>
          )}
        </div>

        <div className="grid gap-2">
          <Label htmlFor="entry-notes">
            Notes <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Textarea id="entry-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} className="min-h-16" />
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid || pending}>
          {pending && <Spinner />}
          {tx ? "Save" : "Add"}
          {!tx && cents !== null && account && (
            <Money cents={cents} currency={account.currency} tone="plain" className="font-normal opacity-80" />
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Confirm, then delete a transaction entered by hand or recorded from an email alert. */
export function DeleteEntryDialog({
  tx,
  account,
  onOpenChange,
}: {
  tx: TxView;
  account: TxAccountView | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const check = useCheckOnClose(onOpenChange);
  const [pending, startTransition] = useTransition();

  function remove() {
    startTransition(async () => {
      const res = await callAction(
        () => deleteManualTransactionAction({ id: tx.id, version: tx.version }),
        "No answer from the server, so this may or may not be deleted. Close this when you're back online to see.",
      );
      if (!res.ok) {
        if (!res.lost) check.onFailed();
        toast.error(res.error, { duration: 10_000 });
        return;
      }
      const { balanceCents: balance, countedOn, banks, alerts } = res.data;
      toast.success(
        banks
          ? "Your entry is gone. The bank reported this one too, so its own transaction stays."
          : alerts
          ? "Your entry is gone. The bank's alert email had this purchase too, so it is recorded from there now."
          : balance === null || !account
          ? "Deleted."
          : countedOn
            ? `Deleted. The balance recorded on ${formatDateShort(countedOn)} stays as it was.`
            : `Deleted. ${account.name} is now ${formatCents(balance, { currency: account.currency })}.`,
      );
      onOpenChange(false);
    });
  }

  return (
    <AlertDialog open onOpenChange={check.onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this transaction?</AlertDialogTitle>
          <AlertDialogDescription>
            {tx.payee}, <Money cents={tx.amountCents} currency={tx.currency} tone="plain" /> on {formatDateShort(tx.date)}
            {account ? ` in ${account.name}` : ""}.{" "}
            {account?.entriesMoveBalance
              ? "The balance moves back too, unless a balance recorded after it already counts it. "
              : ""}
            {tx.isEmailAlert ? "It came from a bank alert email, which won't be read again. " : ""}
            {tx.receipts.length === 1 ? "Its receipt is deleted with it. " : tx.receipts.length > 1 ? `Its ${tx.receipts.length} receipts are deleted with it. ` : ""}
            This can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              remove();
            }}
          >
            {pending && <Spinner />} Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
