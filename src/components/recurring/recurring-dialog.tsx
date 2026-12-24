"use client";

import { ChevronsUpDown, CircleDashed } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { createRecurringAction, updateRecurringAction } from "@/lib/actions/recurring";
import { callAction } from "@/lib/call-action";
import type { SeriesView } from "@/lib/data/recurring";
import type { CategoryOption } from "@/lib/data/transactions";
import type { RecurringFrequency } from "@/lib/db/schema";
import { twiceAMonthText } from "@/lib/finance/cadence";
import { editedSchedule, FREQUENCY_LABEL } from "@/lib/finance/recurring";
import { centsToDecimalString, parseMoneyToCents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";

const NO_ACCOUNT = "none";

export interface RecurringAccountOption {
  id: string;
  name: string;
  visibility: "personal" | "shared";
  editable: boolean;
}

export function RecurringDialog({
  open,
  onOpenChange,
  series,
  accounts,
  categoryOptions,
  categoryLabels,
  today,
  defaultScope,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Edit when set, create otherwise. */
  series: SeriesView | null;
  accounts: RecurringAccountOption[];
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
  today: string;
  defaultScope: "family" | "personal";
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open && (
          <RecurringForm
            key={series?.id ?? "new"}
            series={series}
            accounts={accounts}
            categoryOptions={categoryOptions}
            categoryLabels={categoryLabels}
            today={today}
            defaultScope={defaultScope}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RecurringForm({
  series,
  accounts,
  categoryOptions,
  categoryLabels,
  today,
  defaultScope,
  onDone,
}: {
  series: SeriesView | null;
  accounts: RecurringAccountOption[];
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
  today: string;
  defaultScope: "family" | "personal";
  onDone: () => void;
}) {
  const router = useRouter();
  const editable = accounts.filter((a) => a.editable);
  const [name, setName] = useState(series?.name ?? "");
  const [payee, setPayee] = useState(series?.payee ?? "");
  const [amount, setAmount] = useState(series ? centsToDecimalString(Math.abs(series.amountCents)) : "");
  const [direction, setDirection] = useState<"bill" | "income">(series && series.amountCents > 0 ? "income" : "bill");
  const [frequency, setFrequency] = useState<RecurringFrequency>(series?.frequency ?? "monthly");
  const [nextDueDate, setNextDueDate] = useState(series?.nextDueDate ?? today);
  const [accountId, setAccountId] = useState<string>(series?.accountId ?? NO_ACCOUNT);
  const [categoryId, setCategoryId] = useState<string | null>(series?.categoryId ?? null);
  const [scope, setScope] = useState<"family" | "personal">(series?.scope ?? defaultScope);
  const [isSubscription, setIsSubscription] = useState(series?.isSubscription ?? false);
  const [notes, setNotes] = useState(series?.notes ?? "");
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  const account = accounts.find((a) => a.id === accountId);
  const forcedPersonal = account?.visibility === "personal";
  // Who sees an item is decided when it's added; an edit keeps it.
  const effectiveScope = series ? series.scope : forcedPersonal ? "personal" : scope;
  const familyOnPersonal = !!series && series.scope === "family" && forcedPersonal;
  const cents = parseMoneyToCents(amount);
  const dueRead = /^\d{4}-\d{2}-\d{2}$/.test(nextDueDate);
  const valid = name.trim().length > 0 && cents !== null && cents !== 0 && dueRead;
  // Twice a month: the day of the month its two days follow from (the schedule's own while the date stays as shown).
  const dueKept = nextDueDate === series?.nextDueDate;
  const twice =
    frequency === "semimonthly" && dueRead
      ? Number((series ? editedSchedule({ ...series, startsOn: null }, { frequency, dueDate: nextDueDate, dueKept, paymentsKept: true }).anchorDate : nextDueDate).slice(8))
      : null;

  function submit() {
    startTransition(async () => {
      const payload = {
        name,
        payee: payee || null,
        amount,
        direction,
        frequency,
        nextDueDate,
        accountId: accountId === NO_ACCOUNT ? null : accountId,
        categoryId,
        scope: effectiveScope,
        isSubscription,
        notes: notes || null,
        amountToleranceBps: series?.amountToleranceBps,
      };
      const res = series
        ? await callAction(() => updateRecurringAction({ ...payload, id: series.id, dueKept }))
        : await saveOnce((saveId) => createRecurringAction(payload, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(series ? "Saved." : `${name} added.`);
      router.refresh();
      onDone();
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{series ? "Edit recurring item" : "Add a recurring bill or income"}</DialogTitle>
        <DialogDescription>
          Payments are matched by account, payee and amount (±{((series?.amountToleranceBps ?? 1000) / 100).toFixed(0)}%) to mark each one
          paid.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="rc-name">Name</Label>
            <Input id="rc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Water bill" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rc-payee">Payee on statement (optional)</Label>
            <Input id="rc-payee" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="CITY WATER" />
          </div>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
          <div className="grid gap-2">
            <Label htmlFor="rc-amount">Amount</Label>
            <Input
              id="rc-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="num"
              aria-invalid={amount !== "" && (cents === null || cents === 0) ? true : undefined}
            />
          </div>
          <RadioGroup
            value={direction}
            onValueChange={(v) => setDirection(v as "bill" | "income")}
            className="flex gap-1 rounded-lg border border-hairline p-1"
            aria-label="Direction"
          >
            {(["bill", "income"] as const).map((d) => (
              <label
                key={d}
                className={cn(
                  "flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-sm",
                  direction === d && "bg-muted font-medium",
                )}
              >
                <RadioGroupItem value={d} className="sr-only" aria-label={d === "bill" ? "Bill" : "Income"} />
                {d === "bill" ? "Bill" : "Income"}
              </label>
            ))}
          </RadioGroup>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="rc-frequency">Repeats</Label>
            <Select value={frequency} onValueChange={(v) => setFrequency(v as RecurringFrequency)}>
              <SelectTrigger id="rc-frequency" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(FREQUENCY_LABEL) as RecurringFrequency[]).map((f) => (
                  <SelectItem key={f} value={f}>
                    {FREQUENCY_LABEL[f]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rc-due">Next due</Label>
            <Input id="rc-due" type="date" value={nextDueDate} onChange={(e) => setNextDueDate(e.target.value)} className="num" aria-describedby={twice ? "rc-twice" : undefined} />
          </div>
          {twice && (
            <p id="rc-twice" className="col-span-2 -mt-1 text-xs text-muted-foreground">
              Falls on {twiceAMonthText(twice)}.{(twice === 15 || twice === 30) && " For the 1st and the 15th, pick a date on the 1st."}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="rc-account">Paid from</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="rc-account" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ACCOUNT}>Any account</SelectItem>
                {editable.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>Category</Label>
            <CategoryPicker options={categoryOptions} value={categoryId} onChange={setCategoryId} noneLabel="No category">
              <Button variant="outline" className={cn("w-full justify-between font-normal", !categoryId && "text-muted-foreground")}>
                <span className="flex min-w-0 items-center gap-2">
                  {!categoryId && <CircleDashed />}
                  <span className="truncate">{categoryId ? (categoryLabels[categoryId] ?? "Category") : "No category"}</span>
                </span>
                <ChevronsUpDown className="opacity-50" />
              </Button>
            </CategoryPicker>
          </div>
        </div>

        <div className="grid gap-2">
          <Label id="rc-scope">Visible to</Label>
          <RadioGroup
            value={effectiveScope}
            onValueChange={(v) => setScope(v as "family" | "personal")}
            aria-labelledby="rc-scope"
            className="grid-cols-2"
            disabled={forcedPersonal || !!series}
          >
            <label className="flex items-center gap-2 rounded-lg border border-hairline p-2.5 text-sm">
              <RadioGroupItem value="family" aria-label="Household" /> Household
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-hairline p-2.5 text-sm">
              <RadioGroupItem value="personal" aria-label="Only me" /> Only me
            </label>
          </RadioGroup>
          {familyOnPersonal ? (
            <p className="text-xs text-outflow">A household item can&apos;t be paid from a personal account.</p>
          ) : series ? (
            <p className="text-xs text-muted-foreground">Who sees it was set when it was added.</p>
          ) : (
            forcedPersonal && <p className="text-xs text-muted-foreground">Bills paid from a personal account stay personal.</p>
          )}
        </div>

        <label className="flex items-center justify-between gap-3 rounded-lg border border-hairline p-3 text-sm">
          <span>
            <span className="font-medium">Subscription</span>
            <span className="block text-xs text-muted-foreground">Counted in the subscriptions total.</span>
          </span>
          <Switch checked={isSubscription} onCheckedChange={setIsSubscription} aria-label="Subscription" />
        </label>

        <div className="grid gap-2">
          <Label htmlFor="rc-notes">Notes (optional)</Label>
          <Textarea id="rc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={500} />
        </div>
      </div>
      <DialogFooter>
        <Button onClick={submit} disabled={!valid || pending}>
          {pending && <Spinner />} {series ? "Save" : "Add"}
        </Button>
      </DialogFooter>
    </>
  );
}
