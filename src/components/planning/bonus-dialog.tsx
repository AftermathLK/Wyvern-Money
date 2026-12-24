"use client";

import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { saveBonusAction } from "@/lib/actions/bonuses";
import type { BonusPlace } from "@/lib/data/bonuses";
import { formatMonthLabel, type ISOMonth } from "@/lib/dates";
import { BONUS_NAME_MAX, BONUS_PARTS_MAX, nextBonusMonth, placeKey, type BonusPart, type PlannedBonus } from "@/lib/finance/bonuses";
import { centsToDecimalString, formatCents, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";

/** What the dialog starts from: a bonus to change (with its id), or one off the paystubs. */
export interface BonusDraft {
  id: string | null;
  name: string;
  month: ISOMonth | "";
  yearly: boolean;
  amountCents: Cents | null;
  parts: BonusPart[];
}

export const emptyBonus: BonusDraft = { id: null, name: "", month: "", yearly: false, amountCents: null, parts: [] };

/** A saved bonus as a draft: a yearly one opens on its next month. */
export function draftOf(b: PlannedBonus, thisMonth: ISOMonth): BonusDraft {
  return { id: b.id, name: b.name, month: nextBonusMonth(b, thisMonth) ?? b.month, yearly: b.yearly, amountCents: b.amountCents, parts: b.parts };
}

interface Row {
  key: number;
  place: string;
  amount: string;
}

/** A typed amount: null when it doesn't read as more than zero. */
function positive(text: string): Cents | null {
  const c = parseMoneyToCents(text);
  return c != null && c > 0 ? c : null;
}

function AmountBox({ id, value, onChange, currency, label, className }: { id: string; value: string; onChange: (v: string) => void; currency: string; label?: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
      <Input id={id} aria-label={label} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="num pl-11 text-right" placeholder="0" />
    </div>
  );
}

/** Plan a bonus, or change one. */
export function BonusDialog({
  draft,
  onClose,
  places,
  thisMonth,
  currency,
}: {
  draft: BonusDraft;
  onClose: () => void;
  places: BonusPlace[];
  thisMonth: ISOMonth;
  currency: string;
}) {
  const [name, setName] = useState(draft.name);
  const [month, setMonth] = useState<string>(draft.month);
  const [yearly, setYearly] = useState(draft.yearly);
  const [amount, setAmount] = useState(draft.amountCents ? centsToDecimalString(draft.amountCents) : "");
  const [rows, setRows] = useState<Row[]>(() =>
    draft.parts.length
      ? draft.parts.map((p, key) => ({ key, place: placeKey(p), amount: centsToDecimalString(p.cents) }))
      : places.length
        ? [{ key: 0, place: "", amount: "" }]
        : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  const amountCents = positive(amount);
  const planned = sumCents(rows.map((r) => positive(r.amount) ?? 0));
  const left = amountCents === null ? null : amountCents - planned;
  const byKey = new Map(places.map((p) => [placeKey(p), p]));
  const taken = new Set(rows.map((r) => r.place));
  const groups = [
    { label: "Debts", list: places.filter((p) => p.kind !== "goal") },
    { label: "Goals", list: places.filter((p) => p.kind === "goal") },
  ].filter((g) => g.list.length > 0);

  const change = (key: number, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = () => setRows((all) => [...all, { key: Math.max(-1, ...all.map((r) => r.key)) + 1, place: "", amount: "" }]);

  function save() {
    setError(null);
    if (!name.trim()) return setError("Give it a name.");
    if (!month) return setError("Pick the month it's expected.");
    if (amountCents === null) return setError("Type what you expect to keep as an amount, e.g. 2500.");
    const parts: BonusPart[] = [];
    for (const r of rows) {
      if (!r.place && !r.amount.trim()) continue;
      const place = byKey.get(r.place);
      const cents = positive(r.amount);
      if (!place) return setError("Pick where each part goes, or remove it.");
      if (cents === null) return setError(`Type how much goes to ${place.label}, or remove it.`);
      parts.push({ kind: place.kind, id: place.id, cents });
    }
    if (left !== null && left < 0) return setError("The parts add up to more than the bonus.");
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveBonusAction({ id: draft.id, bonus: { name, month, yearly, amountCents, parts } }, saveId));
      if (res.ok) {
        toast.success(draft.id ? `Saved ${name.trim()}.` : `Planned ${name.trim()}.`);
        onClose();
      } else setError(res.error);
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {draft.id ? "Edit bonus" : "Plan a bonus"} {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>Money you expect once, or once a year: a bonus, incentive pay, a tax refund. Only you see it.</DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="bonus-name">Name</Label>
            <Input id="bonus-name" value={name} maxLength={BONUS_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Annual bonus, tax refund…" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="bonus-amount">What you&apos;ll keep</Label>
              <AmountBox id="bonus-amount" value={amount} onChange={setAmount} currency={currency} />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="bonus-month">Expected in</Label>
              <Input id="bonus-month" type="month" min={thisMonth} value={month} onChange={(e) => setMonth(e.target.value)} className="num" />
            </div>
            <p className="col-span-2 -mt-1.5 text-xs text-muted-foreground">After taxes and whatever else comes out of it.</p>
          </div>

          <div className="flex items-center gap-2">
            <Switch id="bonus-yearly" checked={yearly} onCheckedChange={setYearly} />
            <Label htmlFor="bonus-yearly" className="font-normal">
              Every year{month ? ` in ${formatMonthLabel(month).split(" ")[0]}` : ""}
            </Label>
          </div>

          <div className="grid grid-cols-1 gap-2">
            <span className="text-sm font-medium">Where it goes</span>
            {places.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Add a goal, or a rate and payment to a card or loan on Debt payoff, and part of it can go there.
              </p>
            ) : (
              <>
                {rows.map((r) => {
                  const place = byKey.get(r.place);
                  const late = !!place?.targetMonth && !!month && month >= place.targetMonth;
                  return (
                    <div key={r.key} className="grid grid-cols-1 gap-1">
                      <div className="flex items-center gap-2">
                        <Select value={r.place} onValueChange={(v) => change(r.key, { place: v })}>
                          <SelectTrigger className="min-w-0 flex-1" aria-label="Where it goes">
                            <SelectValue placeholder="Debt or goal" />
                          </SelectTrigger>
                          <SelectContent>
                            {groups.map((g) => (
                              <SelectGroup key={g.label}>
                                <SelectLabel>{g.label}</SelectLabel>
                                {g.list.map((p) => (
                                  <SelectItem key={placeKey(p)} value={placeKey(p)} disabled={placeKey(p) !== r.place && taken.has(placeKey(p))}>
                                    {p.label}
                                    {p.note && <span className="text-xs text-muted-foreground">{p.note}</span>}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            ))}
                          </SelectContent>
                        </Select>
                        <AmountBox id={`bonus-part-${r.key}`} label={place ? `Amount to ${place.label}` : "Amount"} value={r.amount} onChange={(v) => change(r.key, { amount: v })} currency={currency} className="w-28 shrink-0 sm:w-32" />
                        <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove this part" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}>
                          <X />
                        </Button>
                      </div>
                      {late && (
                        <p className="text-xs text-warning">
                          That goal is due by the start of {formatMonthLabel(place.targetMonth!)}, before this comes in.
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={add} disabled={rows.length >= Math.min(places.length, BONUS_PARTS_MAX)}>
                    <Plus /> Add a place
                  </Button>
                  {left !== null && (
                    <span className={cn("text-xs", left < 0 ? "text-destructive" : "text-muted-foreground")}>
                      <span className="num">{formatCents(Math.abs(left), { currency })}</span> {left < 0 ? "more than the bonus" : "not planned"}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {draft.id ? "Save" : "Plan it"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
