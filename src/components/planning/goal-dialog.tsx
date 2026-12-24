"use client";

import { Lock } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { saveGoalAction } from "@/lib/actions/goals";
import type { GoalAccountChoice, GoalCategoryChoice, GoalView } from "@/lib/data/goals";
import { formatMonthLabel, type ISODate, type ISOMonth } from "@/lib/dates";
import { GOAL_NAME_MAX, GOAL_TRACKING_LABELS, monthsBetween, neededMonthly, REPEAT_CHOICES } from "@/lib/finance/goals";
import { centsToDecimalString, formatCents, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";

type Tracking = GoalView["tracking"];

function MoneyField({ id, label, value, onChange, currency, placeholder }: { id: string; label: string; value: string; onChange: (v: string) => void; currency: string; placeholder?: string }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
        <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="num pl-11 text-right" placeholder={placeholder} />
      </div>
    </div>
  );
}

/** A typed amount: null when empty, NaN when it doesn't read as a positive amount. */
function amount(text: string): Cents | null {
  if (!text.trim()) return null;
  const c = parseMoneyToCents(text);
  return c != null && c >= 0 ? c : Number.NaN;
}

/** Add or change a goal. Family goals follow shared accounts and family categories only. */
export function GoalDialog({
  goal,
  open,
  onOpenChange,
  accounts,
  categories,
  defaultScope,
  today,
  currency,
}: {
  goal: GoalView | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  accounts: GoalAccountChoice[];
  categories: GoalCategoryChoice[];
  defaultScope: "family" | "personal";
  today: ISODate;
  currency: string;
}) {
  const thisMonth = today.slice(0, 7);
  const [name, setName] = useState(goal?.name ?? "");
  const [scope, setScope] = useState<"family" | "personal">(goal?.scope ?? defaultScope);
  const [tracking, setTracking] = useState<Tracking>(goal?.tracking ?? (accounts.length ? "accounts" : "manual"));
  const [target, setTarget] = useState(goal ? centsToDecimalString(goal.targetCents) : "");
  const [month, setMonth] = useState<string>(goal?.targetMonth ?? "");
  const [repeat, setRepeat] = useState<string>(goal?.repeatMonths ? String(goal.repeatMonths) : "none");
  const [monthly, setMonthly] = useState(goal?.monthlyCents ? centsToDecimalString(goal.monthlyCents) : "");
  const [picked, setPicked] = useState<Set<string>>(new Set(goal?.accounts.map((a) => a.id) ?? []));
  const [since, setSince] = useState(goal?.tracking === "accounts" && goal.countFrom ? "since" : "all");
  const [countFrom, setCountFrom] = useState<string>(goal?.countFrom ?? today);
  const [categoryId, setCategoryId] = useState<string>(goal?.category?.id ?? "");
  const [manual, setManual] = useState(goal?.manualCents != null ? centsToDecimalString(goal.manualCents) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  const family = scope === "family";
  const usable = (a: GoalAccountChoice) => !family || a.shared;
  const category = categories.find((c) => c.id === categoryId) ?? null;
  const categoryChoices = categories.filter((c) => !family || c.scope === "family");
  const groups = [...new Set(categoryChoices.map((c) => c.groupName))];

  // What the form already knows about the amount so far (for the "needs a month" line).
  const targetCents = amount(target);
  const known: Cents | null =
    tracking === "manual"
      ? (amount(manual) ?? 0)
      : tracking === "accounts" && since === "all"
        ? sumCents(accounts.filter((a) => picked.has(a.id) && usable(a)).map((a) => a.balanceCents))
        : tracking === "accounts" && countFrom === today
          ? 0
          : null;
  const monthsLeft = month ? monthsBetween(thisMonth, month) : null;
  const needed = targetCents && !Number.isNaN(targetCents) && known != null && monthsLeft != null ? neededMonthly(targetCents - known, monthsLeft) : null;

  function toggle(id: string, on: boolean) {
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function save() {
    setError(null);
    if (!name.trim()) return setError("Give the goal a name.");
    if (targetCents == null || Number.isNaN(targetCents) || targetCents <= 0) return setError("Type the target as an amount, e.g. 5000.");
    const monthlyCents = amount(monthly);
    if (Number.isNaN(monthlyCents) || monthlyCents === 0) return setError("Type the monthly amount as an amount, or leave it empty.");
    const manualCents = tracking === "manual" ? amount(manual) : null;
    if (Number.isNaN(manualCents)) return setError("Type what's saved so far as an amount, or leave it empty.");
    const accountIds = [...picked].filter((id) => accounts.some((a) => a.id === id && usable(a)));
    if (tracking === "accounts" && !accountIds.length && !(goal && goal.accounts.length === 0 && goal.tracking === "accounts")) {
      return setError("Pick at least one account.");
    }
    if (tracking === "category" && !categoryId) return setError("Pick a category.");
    if (repeat !== "none" && !month) return setError("A goal that repeats needs a month.");
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveGoalAction({
        id: goal?.id ?? null,
        goal: {
          name,
          scope,
          tracking,
          targetCents,
          targetMonth: month || null,
          repeatMonths: month && repeat !== "none" ? Number(repeat) : null,
          monthlyCents,
          accountIds: tracking === "accounts" ? accountIds : [],
          countFrom: tracking === "accounts" && since === "since" ? countFrom : null,
          categoryId: tracking === "category" ? categoryId : null,
          manualCents: tracking === "manual" ? (manualCents ?? 0) : null,
        },
      }, saveId));
      if (res.ok) {
        toast.success(goal ? `Saved ${name.trim()}.` : `Added ${name.trim()}.`, {
          description: res.data.rolloverOn ? `${category?.label ?? "Its category"}'s budget now rolls over, so what isn't spent builds up.` : undefined,
        });
        onOpenChange(false);
      } else setError(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {goal ? "Edit goal" : "New goal"} {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>Save toward something, or put money aside each month for a bill that comes once a year.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="goal-name">Name</Label>
            <Input id="goal-name" value={name} maxLength={GOAL_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Emergency fund, car insurance, a trip…" />
          </div>

          {goal ? (
            <p className="text-xs text-muted-foreground">
              {goal.scope === "family" ? "A family goal: everyone in the household sees it." : "Just for you: no one else sees it."}
            </p>
          ) : (
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Who sees it</span>
              <ToggleGroup type="single" variant="outline" size="sm" aria-label="Who sees it" value={scope} onValueChange={(v) => v && setScope(v as "family" | "personal")} className="w-fit">
                <ToggleGroupItem value="family" className="px-3 text-xs">
                  Family
                </ToggleGroupItem>
                <ToggleGroupItem value="personal" className="px-3 text-xs">
                  <Lock className="size-3" aria-hidden /> Just me
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <MoneyField id="goal-target" label="Target" value={target} onChange={setTarget} currency={currency} placeholder="0" />
            <div className="grid gap-1.5">
              <Label htmlFor="goal-month">Ready by (optional)</Label>
              <Input id="goal-month" type="month" min={thisMonth} value={month} onChange={(e) => setMonth(e.target.value)} className="num" />
            </div>
          </div>
          {month && (
            <div className="-mt-1 grid gap-1.5">
              <Label htmlFor="goal-repeat">Repeats</Label>
              <Select value={repeat} onValueChange={setRepeat}>
                <SelectTrigger id="goal-repeat" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Doesn&apos;t repeat</SelectItem>
                  {REPEAT_CHOICES.map((c) => (
                    <SelectItem key={c.months} value={String(c.months)}>
                      {c.label} (a sinking fund)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Ready by the start of {formatMonthLabel(month as ISOMonth)}
                {repeat !== "none" ? ", then the next one once it has passed." : "."}
              </p>
            </div>
          )}

          <div className="grid gap-1.5">
            <span className="text-sm font-medium">Track it with</span>
            <ToggleGroup type="single" variant="outline" size="sm" aria-label="Track it with" value={tracking} onValueChange={(v) => v && setTracking(v as Tracking)} className="w-full">
              {(["accounts", "category", "manual"] as const).map((t) => (
                <ToggleGroupItem key={t} value={t} className="min-w-0 flex-1 text-xs">
                  {GOAL_TRACKING_LABELS[t]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {tracking === "accounts" && (
            <div className="grid gap-2">
              {accounts.length === 0 ? (
                <p className="text-sm text-muted-foreground">No checking, savings or investment accounts to follow here.</p>
              ) : (
                <ul className="grid max-h-52 grid-cols-1 gap-1 overflow-y-auto rounded-lg border border-hairline p-1">
                  {accounts.map((a) => {
                    const off = !usable(a);
                    return (
                      <li key={a.id}>
                        <label
                          className={cn("flex items-center gap-3 rounded-md px-2 py-1.5 text-sm", off ? "opacity-50" : "cursor-pointer hover:bg-muted/60")}
                          title={off ? "Personal: a family goal follows only shared accounts" : undefined}
                        >
                          <Checkbox aria-label={a.name} checked={picked.has(a.id) && !off} disabled={off} onCheckedChange={(v) => toggle(a.id, v === true)} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{a.name}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {[a.institution, a.mask && `···· ${a.mask}`, off && "personal"].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                          <span className="num text-xs text-muted-foreground">{formatCents(a.balanceCents, { currency: a.currency, hideCents: true })}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="goal-count">Count</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={since} onValueChange={setSince}>
                    <SelectTrigger id="goal-count" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">The whole balance</SelectItem>
                      <SelectItem value="since">Only what&apos;s added from…</SelectItem>
                    </SelectContent>
                  </Select>
                  {since === "since" && (
                    <Input aria-label="Count from" type="date" max={today} value={countFrom} onChange={(e) => setCountFrom(e.target.value)} className="num w-40" />
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {since === "since"
                    ? "For money already in the account for something else: only growth after that day counts."
                    : "Everything in the accounts counts toward the goal."}
                </p>
              </div>
            </div>
          )}

          {tracking === "category" && (
            <div className="grid gap-1.5">
              <Label htmlFor="goal-category">Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger id="goal-category" className="w-full">
                  <SelectValue placeholder="Pick a category" />
                </SelectTrigger>
                <SelectContent>
                  {groups.map((g) => (
                    <SelectGroup key={g}>
                      <SelectLabel>{g}</SelectLabel>
                      {categoryChoices
                        .filter((c) => c.groupName === g)
                        .map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Counts what the category&apos;s budget has built up: budgeted minus spent, the &ldquo;available&rdquo; Budget shows for it.
                {category && category.budgetMode !== "rollover_envelope" && " Its budget will roll over month to month, so what isn't spent builds up."}
              </p>
            </div>
          )}

          {tracking === "manual" && (
            <MoneyField id="goal-manual" label="Saved so far" value={manual} onChange={setManual} currency={currency} placeholder="0" />
          )}

          <MoneyField id="goal-monthly" label="Planning to put in each month (optional)" value={monthly} onChange={setMonthly} currency={currency} />

          {needed != null && monthsLeft != null && (
            <p className="text-xs text-muted-foreground">
              {needed === 0 ? (
                "Already there."
              ) : (
                <>
                  Needs <span className="num text-foreground">{formatCents(needed, { currency })}</span> a month for {monthsLeft} month
                  {monthsLeft === 1 ? "" : "s"}.
                </>
              )}
            </p>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {goal ? "Save" : "Add goal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
