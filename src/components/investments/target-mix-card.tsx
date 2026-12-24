"use client";

import { Check, Crosshair, Pencil } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { removeTargetMixAction, saveTargetMixAction } from "@/lib/actions/investments";
import { callAction } from "@/lib/call-action";
import type { AllocationSlice } from "@/lib/data/investments";
import type { TargetKind, TargetMixView } from "@/lib/data/target-mix";
import { ASSET_CLASSES, type AssetClass } from "@/lib/finance/investments";
import {
  formatPoints,
  formatShare,
  mixFromCurrent,
  NEW_MONEY_MAX_CENTS,
  parseShare,
  planMix,
  TARGET_BAND_DEFAULT_BPS,
  TARGET_BAND_MAX_BPS,
  TARGET_TOTAL_BPS,
  targetProblem,
  type MixPlan,
  type MixRow,
  type TargetMix,
  type TargetWeights,
} from "@/lib/finance/target-mix";
import { centsToDecimalString, formatBps, formatCents, parseMoneyToCents, type Cents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { assetClassColor } from "./allocation-cards";

type Mode = "rebalance" | "add";

const points = (bps: number) => `${formatShare(Math.abs(bps))} pts`;
const signedPoints = (bps: number) => {
  const text = formatPoints(bps);
  return text === "0.0" ? text : `${bps > 0 ? "+" : "−"}${text}`;
};

const KIND_TEXT: Record<TargetKind, string> = {
  family: "The family's target: the Family scope uses it, and any member can change it.",
  personal: "Your own target: All and Personal use it. Only you see it.",
};

/** Share now (bar) against the target (line), on a scale that fits the largest of either. */
function ShareBar({ row, scaleBps }: { row: MixRow; scaleBps: number }) {
  const at = (bps: number) => `${Math.min(100, Math.max(0, (bps / scaleBps) * 100))}%`;
  return (
    <div className="relative h-2.5 w-full rounded-full bg-muted" aria-hidden>
      <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: at(row.nowBps), background: assetClassColor(row.label) }} />
      <div className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: at(row.targetBps) }} />
    </div>
  );
}

function Move({ cents, currency, mode }: { cents: Cents; currency: string; mode: Mode }) {
  if (cents === 0) return <span className="text-muted-foreground">—</span>;
  // To the cent, so the moves on screen add up exactly.
  const amount = formatCents(Math.abs(cents), { currency });
  if (mode === "add") return <span className="num">Add {amount}</span>;
  return (
    <span className="num">
      {cents > 0 ? "Buy" : "Sell"} {amount}
    </span>
  );
}

function Summary({ plan, mode, band, currency, onUse }: { plan: MixPlan; mode: Mode; band: number; currency: string; onUse: (cents: Cents) => void }) {
  const money = (c: Cents, hideCents = false) => <span className="num font-medium text-foreground">{formatCents(c, { currency, hideCents })}</span>;
  if (mode === "rebalance") {
    return (
      <p className="text-sm text-muted-foreground">
        {plan.offCount === 0
          ? `Every class is within ${points(band)} of its target.`
          : `${plan.offCount} class${plan.offCount === 1 ? " is" : "es are"} more than ${points(band)} off.`}{" "}
        {plan.buyCents > 0 ? (
          <>
            On target exactly: buy {money(plan.buyCents)} and sell {money(plan.sellCents)}.
          </>
        ) : (
          "Nothing to move."
        )}
      </p>
    );
  }
  const into = plan.rows.filter((r) => r.addCents > 0).length;
  const unreachable = plan.rows.filter((r) => r.targetBps === 0 && r.valueCents > 0).map((r) => r.label);
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      {plan.newMoneyCents > 0 ? (
        <p>
          {money(plan.newMoneyCents)} goes into {into} class{into === 1 ? "" : "es"}, nothing is sold. Afterwards the furthest is{" "}
          {formatPoints(plan.maxDriftAfterBps)} pts off.
        </p>
      ) : (
        <p>Type the money you&apos;ll put in: it goes to the classes below target, in proportion to how far below each is.</p>
      )}
      {plan.toReachCents !== null && plan.toReachCents > plan.newMoneyCents && (
        <p>
          About {money(plan.toReachCents, true)} added this way would bring every class to its target.{" "}
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => onUse(plan.toReachCents!)}>
            Use that
          </button>
        </p>
      )}
      {plan.toReachCents === null && unreachable.length > 0 && (
        <p>Adding alone can&apos;t reach the target: {unreachable.join(" and ")} has no share in it.</p>
      )}
    </div>
  );
}

export function TargetMixCard({
  target,
  slices,
  currency,
  balanceOnly,
  selected,
  onSelect,
}: {
  target: TargetMixView;
  slices: AllocationSlice[];
  currency: string;
  /** Accounts that report only a balance: not in the mix. */
  balanceOnly: number;
  selected: string | null;
  onSelect: (label: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<Mode>("rebalance");
  const [amount, setAmount] = useState("");
  const typed = parseMoneyToCents(amount);
  const newMoney = mode === "add" && typed !== null && typed > 0 && typed <= NEW_MONEY_MAX_CENTS ? typed : 0;
  const mix = target.mix;
  const plan = mix ? planMix(slices, mix, newMoney) : null;
  const scaleBps = plan ? Math.min(TARGET_TOTAL_BPS, Math.ceil(Math.max(...plan.rows.map((r) => Math.max(r.nowBps, r.targetBps, r.afterBps))) / 1000) * 1000) || 1000 : 1000;

  return (
    <Card className="mb-4 gap-4">
      <CardHeader>
        <CardTitle>Target mix</CardTitle>
        <CardDescription>{mix ? KIND_TEXT[target.kind] : "The share you want in each asset class, and the money that would bring you there."}</CardDescription>
        {mix && (
          <CardAction>
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="@container grid grid-cols-1 gap-3">
        {!mix ? (
          <div className="grid place-items-center gap-3 rounded-lg border border-dashed border-hairline px-4 py-8 text-center">
            <p className="max-w-md text-sm text-muted-foreground">
              {target.kind === "family"
                ? "No family target yet. Any member can set one; the Family scope uses it."
                : "No target of your own yet. All and Personal use it, and only you see it."}
            </p>
            <Button size="sm" onClick={() => setEditing(true)}>
              <Crosshair /> Set a target
            </Button>
          </div>
        ) : !plan ? (
          <p className="text-sm text-muted-foreground">Nothing held in this scope to compare with the target.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup type="single" size="sm" variant="outline" value={mode} onValueChange={(v) => v && setMode(v as Mode)} aria-label="How to get there">
                <ToggleGroupItem value="rebalance" className="px-3">
                  Buy and sell
                </ToggleGroupItem>
                <ToggleGroupItem value="add" className="px-3">
                  Add money only
                </ToggleGroupItem>
              </ToggleGroup>
              {mode === "add" && (
                <div className="relative w-40">
                  <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
                  <Input
                    aria-label="Money to add"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0"
                    className="num h-8 pl-11 text-right"
                  />
                </div>
              )}
            </div>
            <Summary plan={plan} mode={mode} band={mix.bandBps} currency={currency} onUse={(c) => setAmount(centsToDecimalString(c))} />
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-hairline text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-2 font-normal">Class</th>
                    <th className="hidden py-2 pr-2 text-right font-normal @xl:table-cell">Value</th>
                    <th className="py-2 pr-2 text-right font-normal">Now</th>
                    <th className="py-2 pr-2 text-right font-normal">Target</th>
                    <th className="hidden py-2 pr-2 text-right font-normal @md:table-cell">Off by</th>
                    <th className="hidden w-1/4 py-2 pr-4 pl-2 font-normal @2xl:table-cell">
                      <span className="sr-only">Now against target</span>
                    </th>
                    {mode === "add" && <th className="hidden py-2 pr-2 text-right font-normal @md:table-cell">After</th>}
                    <th className="py-2 text-right font-normal">{mode === "add" ? "Add" : "Buy or sell"}</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.rows.map((r) => (
                    <tr key={r.label} className="border-b border-hairline last:border-0">
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          aria-pressed={selected === r.label}
                          onClick={() => onSelect(selected === r.label ? null : r.label)}
                          title="Show its holdings"
                          className={cn("flex items-center gap-2 rounded-md text-left hover:underline", selected === r.label && "font-medium")}
                        >
                          <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: assetClassColor(r.label) }} aria-hidden />
                          <span className="whitespace-nowrap">{r.label}</span>
                        </button>
                      </td>
                      <td className="num hidden py-2 pr-2 text-right text-muted-foreground @xl:table-cell">
                        {formatCents(r.valueCents, { currency, hideCents: true })}
                      </td>
                      <td className="num py-2 pr-2 text-right">{formatBps(r.nowBps, { digits: 1 })}</td>
                      <td className="num py-2 pr-2 text-right">{formatBps(r.targetBps, { digits: 1 })}</td>
                      <td className="hidden py-2 pr-2 text-right @md:table-cell">
                        <span className={cn("num", r.off ? "font-medium text-foreground" : "text-muted-foreground")}>{signedPoints(r.driftBps)}</span>
                        {r.off && <span className="ml-1.5 rounded border border-border px-1 text-[11px] text-muted-foreground">off</span>}
                      </td>
                      <td className="hidden py-2 pr-4 pl-2 @2xl:table-cell">
                        <ShareBar row={r} scaleBps={scaleBps} />
                      </td>
                      {mode === "add" && <td className="num hidden py-2 pr-2 text-right @md:table-cell">{formatBps(r.afterBps, { digits: 1 })}</td>}
                      <td className="py-2 text-right whitespace-nowrap">
                        <Move cents={mode === "add" ? r.addCents : r.moveCents} currency={currency} mode={mode} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid gap-1 text-xs text-muted-foreground">
              <p className="hidden @2xl:block">
                The bar is the share now, the line the target ({formatBps(scaleBps, { digits: 0 })} across).
              </p>
              <p>
                By asset class: pick the funds and accounts yourself. Selling in a taxable account can mean tax on the gains; inside a
                401(k) or IRA it doesn&apos;t. A fund holding several kinds (a target-date or balanced fund) counts in one class.
              </p>
              {balanceOnly > 0 && (
                <p>
                  {balanceOnly} account{balanceOnly === 1 ? " reports" : "s report"} only a balance, without holdings, so {balanceOnly === 1 ? "it isn't" : "they aren't"} in
                  the mix.
                </p>
              )}
            </div>
          </>
        )}
      </CardContent>
      {editing && <TargetMixDialog kind={target.kind} mix={mix} slices={slices} onClose={() => setEditing(false)} />}
    </Card>
  );
}

const shareText = (bps: number | undefined) => (bps ? formatShare(bps) : "");

function TargetMixDialog({ kind, mix, slices, onClose }: { kind: TargetKind; mix: TargetMix | null; slices: AllocationSlice[]; onClose: () => void }) {
  const start: TargetWeights = mix?.weights ?? mixFromCurrent(slices);
  const [values, setValues] = useState<Record<AssetClass, string>>(
    () => Object.fromEntries(ASSET_CLASSES.map((c) => [c, shareText(start[c])])) as Record<AssetClass, string>,
  );
  const [band, setBand] = useState(formatShare(mix?.bandBps ?? TARGET_BAND_DEFAULT_BPS));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const nowBy = new Map(slices.map((s) => [s.label, s.weightBps]));

  const parsed = ASSET_CLASSES.map((c) => [c, parseShare(values[c])] as const);
  const unreadable = parsed.filter(([, v]) => v === null).map(([c]) => c);
  const weights: TargetWeights = Object.fromEntries(parsed.filter(([, v]) => v)) as TargetWeights;
  const bandBps = parseShare(band);
  const problem = unreadable.length ? `Type ${unreadable[0]} as a percent, e.g. 12.5.` : targetProblem({ weights, bandBps: 0 });

  function save() {
    setError(null);
    if (problem) return setError(problem);
    if (bandBps === null || bandBps > TARGET_BAND_MAX_BPS) return setError(`Type how far off counts as off, from 0 to ${formatShare(TARGET_BAND_MAX_BPS)} points.`);
    startTransition(async () => {
      const res = await callAction(() => saveTargetMixAction({ kind, mix: { weights, bandBps } }));
      if (res.ok) {
        toast.success("Saved the target mix.");
        onClose();
      } else setError(res.error);
    });
  }

  function remove() {
    startTransition(async () => {
      const res = await callAction(() => removeTargetMixAction({ kind }));
      if (res.ok) {
        toast.success("Removed the target mix.");
        onClose();
      } else setError(res.error);
    });
  }

  const useToday = () => {
    const today = mixFromCurrent(slices);
    setValues(Object.fromEntries(ASSET_CLASSES.map((c) => [c, shareText(today[c])])) as Record<AssetClass, string>);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {mix ? "Edit the target mix" : "Set a target mix"} {pending && <Spinner className="size-3.5" />}
          </DialogTitle>
          <DialogDescription>{KIND_TEXT[kind]}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="grid grid-cols-1 gap-1.5">
            {ASSET_CLASSES.map((c) => (
              <div key={c} className="flex items-center gap-2">
                <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: assetClassColor(c) }} aria-hidden />
                <Label htmlFor={`target-${c}`} className="min-w-0 flex-1 font-normal">
                  {c}
                  <span className="num ml-2 text-xs text-muted-foreground">now {formatBps(nowBy.get(c) ?? 0, { digits: 1 })}</span>
                </Label>
                <div className="relative w-24">
                  <Input
                    id={`target-${c}`}
                    inputMode="decimal"
                    value={values[c]}
                    onChange={(e) => setValues((v) => ({ ...v, [c]: e.target.value }))}
                    placeholder="0"
                    className="num h-8 pr-7 text-right"
                  />
                  <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            {problem ? (
              <span className="text-muted-foreground">{problem}</span>
            ) : (
              <span className="flex items-center gap-1.5">
                <Check className="size-4 text-inflow" aria-hidden /> Adds up to 100%.
              </span>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={useToday} disabled={!slices.some((s) => s.valueCents > 0)}>
              Use today&apos;s mix
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="target-band" className="min-w-0 flex-1 font-normal">
              A class counts as off once it&apos;s more than
            </Label>
            <div className="relative w-24">
              <Input id="target-band" inputMode="decimal" value={band} onChange={(e) => setBand(e.target.value)} className="num h-8 pr-9 text-right" />
              <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">pts</span>
            </div>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">Percentage points from its target, e.g. 5: a 60% target is off below 55% or above 65%.</p>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {mix ? (
            <Button type="button" variant="ghost" className="text-destructive" onClick={remove} disabled={pending}>
              Remove
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={save} disabled={pending}>
              Save
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
