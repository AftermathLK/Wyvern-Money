"use client";

import { CreditCard, Gift, Pencil, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DebtAccount, DebtPlannerData } from "@/lib/data/debt";
import { addMonths, formatMonthLabel, type ISOMonth } from "@/lib/dates";
import { debtLumps, nextBonusMonth, type PlannedBonus } from "@/lib/finance/bonuses";
import {
  amortizationByYear,
  comparePlans,
  DEBT_KIND_LABELS,
  formatApr,
  formatMonths,
  isInstallment,
  MAX_MONTHS,
  simulatePlan,
  type PlanDebt,
  type PlanLump,
  type PlanResult,
  type Strategy,
} from "@/lib/finance/debt";
import { formatCents, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { DebtDetailsDialog } from "./debt-details-dialog";
import { PlanningNav } from "./planning-nav";

export interface PlannerInitial {
  strategy: Strategy;
  extra: string;
  lump: string;
  mortgages: boolean;
  debt: string | null;
  debtExtra: string;
  /** Count the viewer's planned bonuses. */
  bonuses: boolean;
}

type PlanKey = "avalanche" | "snowball" | "minimums";

/** Fixed per plan, never by rank. */
const SERIES: { key: PlanKey; label: string; color: string; dash?: string }[] = [
  { key: "avalanche", label: "Avalanche", color: "var(--cat-1)" },
  { key: "snowball", label: "Snowball", color: "var(--cat-2)" },
  { key: "minimums", label: "Minimums only", color: "var(--muted-foreground)", dash: "4 4" },
];

const STRATEGY_TEXT: Record<Strategy, string> = {
  avalanche: "Extra goes to the highest rate first: the least interest.",
  snowball: "Extra goes to the smallest balance first: the quickest wins.",
};

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** A typed amount: 0 when empty, null when it doesn't read as one. */
function amountOf(text: string): Cents | null {
  if (!text.trim()) return 0;
  const c = parseMoneyToCents(text);
  return c != null && c >= 0 ? c : null;
}

function AmountInput({ id, label, value, onChange, currency }: { id: string; label: string; value: string; onChange: (v: string) => void; currency: string }) {
  const bad = amountOf(value) === null;
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {label}
      </Label>
      <div className="relative w-36">
        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">{currency}</span>
        <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={bad} className="num h-8 pl-11 text-right" placeholder="0" />
      </div>
    </div>
  );
}

function toPlanDebt(d: DebtAccount): PlanDebt {
  return {
    id: d.id,
    balanceCents: d.owedCents,
    aprMilli: d.details!.aprMilli,
    paymentCents: d.details!.paymentCents,
    introAprMilli: d.details!.introAprMilli ?? null,
    introThrough: d.details!.introThrough ?? null,
  };
}

const monthName = (m: ISOMonth) => formatMonthLabel(m, "short");

/** "Mar 2029 · in 2 years 3 months", or "Never at these payments". */
function Payoff({ month, months }: { month: ISOMonth | null; months: number | null }) {
  if (!month || months == null)
    return (
      <span className="inline-flex items-center gap-1 text-warning">
        <TriangleAlert className="size-3.5" aria-hidden /> Never at this payment
      </span>
    );
  return (
    <span>
      <span className="num">{monthName(month)}</span>
      <span className="block text-xs text-muted-foreground">in {formatMonths(months)}</span>
    </span>
  );
}

const rank = (key: PlanKey, strategy: Strategy) => (key === "minimums" ? 0 : key === strategy ? 2 : 1);

/** Owed over time, one line per plan; each line ends the month it reaches zero. */
function PlanChart({ plans, strategy, first, currency }: { plans: Record<PlanKey, PlanResult>; strategy: Strategy; first: ISOMonth; currency: string }) {
  const longest = Math.max(...SERIES.map((s) => plans[s.key].months.length));
  const span = Math.min(MAX_MONTHS, Math.max(24, Math.min(longest, 2 * plans[strategy].months.length)));
  const points = useMemo(() => {
    const at = (r: PlanResult, k: number) => (k === 0 ? r.startOwedCents : k <= r.months.length ? r.months[k - 1].owedCents : null);
    return Array.from({ length: span + 1 }, (_, k) => ({
      month: addMonths(first, k - 1),
      avalanche: at(plans.avalanche, k),
      snowball: at(plans.snowball, k),
      minimums: at(plans.minimums, k),
    }));
  }, [plans, span, first]);
  const cut = longest > span;

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_11rem]">
      <div className="h-60">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 240 }}>
          <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={48} tickFormatter={(m: string) => (m === points[0].month ? "Now" : monthTick(m, true))} />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickCount={5} tickFormatter={(v: number) => axisCents(v, currency)} />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const pt = payload?.[0]?.payload as (typeof points)[number] | undefined;
                if (!active || !pt) return null;
                return (
                  <TooltipCard title={pt.month === points[0].month ? "Now" : formatMonthLabel(pt.month)}>
                    {SERIES.map((s) =>
                      pt[s.key] == null ? null : (
                        <TooltipRow key={s.key} color={s.color} shape="line" label={s.label} value={formatCents(pt[s.key]!, { currency, hideCents: true })} strong={s.key === strategy} />
                      ),
                    )}
                  </TooltipCard>
                );
              }}
            />
            {/* The baseline first, the chosen plan last (on top when the two orders come out the same). */}
            {[...SERIES].sort((a, b) => rank(a.key, strategy) - rank(b.key, strategy)).map((s) => (
              <Line
                key={s.key}
                type="linear"
                dataKey={s.key}
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray={s.dash}
                strokeOpacity={s.key === strategy || s.key === "minimums" ? 1 : 0.45}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs lg:flex-col lg:pt-2">
        {SERIES.map((s) => (
          <li key={s.key}>
            <LegendItem color={s.color} shape="line" label={<span className={cn(s.key === strategy && "font-medium text-foreground")}>{s.label}</span>} />
          </li>
        ))}
        {cut && <li className="text-muted-foreground">Minimums only runs past the edge.</li>}
      </ul>
    </div>
  );
}

/** One debt's balance as scheduled and with an extra payment. */
function WhatIfChart({ base, extra, first, currency, showExtra, label }: { base: PlanResult; extra: PlanResult; first: ISOMonth; currency: string; showExtra: boolean; label: string }) {
  const span = Math.min(MAX_MONTHS, Math.max(12, base.months.length));
  const points = useMemo(() => {
    const at = (r: PlanResult, k: number) => (k === 0 ? r.startOwedCents : k <= r.months.length ? r.months[k - 1].owedCents : null);
    return Array.from({ length: span + 1 }, (_, k) => ({ month: addMonths(first, k - 1), base: at(base, k), extra: showExtra ? at(extra, k) : null }));
  }, [base, extra, span, first, showExtra]);
  return (
    <div className="h-52">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 208 }}>
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID_STROKE} />
          <XAxis dataKey="month" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={48} tickFormatter={(m: string) => (m === points[0].month ? "Now" : monthTick(m, true))} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickCount={5} tickFormatter={(v: number) => axisCents(v, currency)} />
          <Tooltip
            cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const pt = payload?.[0]?.payload as (typeof points)[number] | undefined;
              if (!active || !pt) return null;
              return (
                <TooltipCard title={pt.month === points[0].month ? "Now" : formatMonthLabel(pt.month)}>
                  {pt.base != null && <TooltipRow color="var(--muted-foreground)" shape="line" label="As scheduled" value={formatCents(pt.base, { currency, hideCents: true })} />}
                  {pt.extra != null && <TooltipRow color="var(--networth)" shape="line" label={label} value={formatCents(pt.extra, { currency, hideCents: true })} strong />}
                </TooltipCard>
              );
            }}
          />
          <Line type="linear" dataKey="base" stroke="var(--muted-foreground)" strokeWidth={2} strokeDasharray="4 4" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }} isAnimationActive={false} />
          {showExtra && (
            <Line type="linear" dataKey="extra" stroke="var(--networth)" strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }} isAnimationActive={false} />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function YearTable({ result, currency }: { result: PlanResult; currency: string }) {
  const years = amortizationByYear(result);
  const [all, setAll] = useState(false);
  const shown = all ? years : years.slice(0, 6);
  return (
    <div className="@container">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Year</TableHead>
            <TableHead className="text-right">Paid</TableHead>
            <TableHead className="text-right">Interest</TableHead>
            <TableHead className="hidden text-right @md:table-cell">Principal</TableHead>
            <TableHead className="text-right">Owed after</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((y) => (
            <TableRow key={y.year}>
              <TableCell className="num">{y.year}</TableCell>
              <TableCell className="text-right">
                <Money cents={y.paidCents} currency={currency} hideCents />
              </TableCell>
              <TableCell className="text-right text-muted-foreground">
                <Money cents={y.interestCents} currency={currency} hideCents />
              </TableCell>
              <TableCell className="hidden text-right @md:table-cell">
                <Money cents={y.principalCents} currency={currency} hideCents />
              </TableCell>
              <TableCell className="text-right">
                <Money cents={y.endBalanceCents} currency={currency} hideCents />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {years.length > 6 && (
        <Button variant="ghost" size="sm" className="mt-1 text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show fewer years" : `Show all ${years.length} years`}
        </Button>
      )}
    </div>
  );
}

const NO_LUMPS: PlanLump[] = [];

/** The viewer's own bonuses in the plan: a switch, which ones count, and what they change. */
function BonusLine({
  on,
  onChange,
  bonuses,
  ids,
  thisMonth,
  currency,
  plan,
  without,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  bonuses: PlannedBonus[];
  /** The debts in the plan. */
  ids: ReadonlySet<string>;
  thisMonth: ISOMonth;
  currency: string;
  plan: PlanResult;
  /** The same plan without them. */
  without: PlanResult;
}) {
  const counted = bonuses.flatMap((b) => {
    const month = nextBonusMonth(b, thisMonth);
    const cents = sumCents(b.parts.filter((p) => p.kind === "plan" || (p.kind === "debt" && ids.has(p.id!))).map((p) => p.cents));
    return month && cents > 0 ? [{ id: b.id, name: b.name, month, yearly: b.yearly, cents }] : [];
  });
  if (!counted.length) return null;
  const saved = without.totalInterestCents - plan.totalInterestCents;
  const sooner = without.months.length - plan.months.length;
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 rounded-lg border border-hairline px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Switch id="plan-bonuses" checked={on} onCheckedChange={onChange} />
        <Label htmlFor="plan-bonuses" className="text-sm font-normal">
          <Gift className="size-3.5 text-muted-foreground" aria-hidden /> Count my bonuses
        </Label>
      </div>
      <p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground sm:pt-0.5">
        {counted.map((c, i) => (
          <span key={c.id}>
            {i > 0 && ", "}
            {c.name} <Money cents={c.cents} currency={currency} hideCents /> in {monthName(c.month)}
            {c.yearly && " and every year"}
          </span>
        ))}
        .{" "}
        {on && plan.debtFreeMonth && !without.debtFreeMonth && "Without them the plan never pays it all. "}
        {on && plan.debtFreeMonth && without.debtFreeMonth && (saved > 0 || sooner > 0) && (
          <>
            They&apos;d save <Money cents={Math.max(0, saved)} currency={currency} hideCents className="text-foreground" /> in interest
            {sooner > 0 && <> and finish {formatMonths(sooner)} sooner</>}.{" "}
          </>
        )}
        {on && plan.debtFreeMonth && without.debtFreeMonth && saved <= 0 && sooner <= 0 && "The debts are paid off before they'd count. "}
        <Link href="/planning/bonuses" className="underline underline-offset-2">
          Edit
        </Link>
      </p>
    </div>
  );
}

export function DebtPlanner({
  data,
  bonuses,
  scope,
  currency,
  initial,
}: {
  data: DebtPlannerData;
  /** The viewer's own. */
  bonuses: PlannedBonus[];
  scope: Scope;
  currency: string;
  initial: PlannerInitial;
}) {
  const pathname = usePathname();
  const [strategy, setStrategy] = useState<Strategy>(initial.strategy);
  const [extraText, setExtraText] = useState(initial.extra);
  const [lumpText, setLumpText] = useState(initial.lump);
  const [mortgages, setMortgages] = useState(initial.mortgages);
  const [selectedId, setSelectedId] = useState<string | null>(initial.debt);
  const [debtExtraText, setDebtExtraText] = useState(initial.debtExtra);
  const [countBonuses, setCountBonuses] = useState(initial.bonuses);
  const [editing, setEditing] = useState<DebtAccount | null>(null);
  const first = data.firstMonth;

  // The choices live in the address (bookmarkable), without a server round trip.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const put = (k: string, v: string | null) => (v ? p.set(k, v) : p.delete(k));
    put("strategy", strategy === "avalanche" ? null : strategy);
    put("extra", extraText.trim() || null);
    put("lump", lumpText.trim() || null);
    put("mortgages", mortgages ? "1" : null);
    put("debt", selectedId);
    put("debtExtra", debtExtraText.trim() || null);
    put("bonuses", countBonuses ? null : "0");
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
  }, [pathname, strategy, extraText, lumpText, mortgages, selectedId, debtExtraText, countBonuses]);

  // Planned: debts with terms, something owed, in the household currency, not paid in full monthly.
  const eligible = useMemo(
    () => data.debts.filter((d) => d.owedCents > 0 && d.details && !d.details.paidInFull && d.currency === currency),
    [data.debts, currency],
  );
  const hasMortgage = eligible.some((d) => d.kind === "mortgage");
  const planned = useMemo(() => eligible.filter((d) => mortgages || d.kind !== "mortgage"), [eligible, mortgages]);
  const missing = data.debts.filter((d) => d.owedCents > 0 && !d.details);
  const extraCents = amountOf(extraText) ?? 0;
  const lumpCents = amountOf(lumpText) ?? 0;
  const thisMonth = data.today.slice(0, 7);
  const allLumps = useMemo(() => debtLumps(bonuses, thisMonth), [bonuses, thisMonth]);
  const lumps = countBonuses ? allLumps : NO_LUMPS;
  const planIds = useMemo(() => new Set(planned.map((d) => d.id)), [planned]);
  const hasLumps = lumps.some((l) => l.debtId === null || planIds.has(l.debtId));
  const plans = useMemo(
    () => (planned.length ? comparePlans(planned.map(toPlanDebt), extraCents, lumpCents, first, lumps) : null),
    [planned, extraCents, lumpCents, first, lumps],
  );
  // The same plans without the bonuses, to say what they change.
  const bare = useMemo(
    () => (planned.length && hasLumps ? comparePlans(planned.map(toPlanDebt), extraCents, lumpCents, first) : null),
    [planned, extraCents, lumpCents, first, hasLumps],
  );
  const alone = useMemo(() => new Map(eligible.map((d) => [d.id, simulatePlan([toPlanDebt(d)], { order: null }, first).debts[0]])), [eligible, first]);
  const chosen = plans?.[strategy] ?? null;
  const byId = new Map(data.debts.map((d) => [d.id, d]));

  // What-if: the debt picked in the table, else a mortgage or other installment loan, else the first.
  const selected =
    eligible.find((d) => d.id === selectedId) ?? eligible.find((d) => d.kind === "mortgage") ?? eligible.find((d) => isInstallment(d.kind)) ?? eligible[0] ?? null;
  const debtExtraCents = amountOf(debtExtraText) ?? 0;
  const selectedLumps = useMemo(() => lumps.filter((l) => l.debtId === selected?.id), [lumps, selected]);
  const showWhatIf = debtExtraCents > 0 || selectedLumps.length > 0;
  const whatIfLabel = !selectedLumps.length ? "With the extra" : debtExtraCents > 0 ? "With the extra and bonuses" : "With your bonuses";
  const whatIf = useMemo(() => {
    if (!selected) return null;
    const pd = toPlanDebt(selected);
    return {
      base: simulatePlan([pd], { order: [pd.id] }, first),
      extra: simulatePlan([pd], { order: [pd.id], extraCents: debtExtraCents, lumps: selectedLumps }, first),
    };
  }, [selected, debtExtraCents, first, selectedLumps]);

  const header = (
    <>
      <PageHeader title="Planning" description={`${SCOPE_LABELS[scope]} · debt payoff`} />
      <PlanningNav />
    </>
  );
  if (!data.debts.length)
    return (
      <>
        {header}
        <Empty className="rounded-xl border border-hairline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CreditCard />
            </EmptyMedia>
            <EmptyTitle>No cards or loans here</EmptyTitle>
            <EmptyDescription>Payoff plans use the credit cards and loans in this view.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </>
    );

  const minimums = plans?.minimums ?? null;
  const savedInterest = chosen && minimums?.debtFreeMonth ? minimums.totalInterestCents - chosen.totalInterestCents : null;
  const sooner = chosen?.debtFreeMonth && minimums?.debtFreeMonth ? minimums.months.length - chosen.months.length : null;

  return (
    <>
      {header}

      {chosen && plans && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Owed" hint={`${planned.length} debt${planned.length === 1 ? "" : "s"} in the plan`}>
            <Money cents={chosen.startOwedCents} currency={currency} hideCents />
          </Stat>
          <Stat label="Debt-free" hint={chosen.debtFreeMonth ? `in ${formatMonths(chosen.months.length)}` : "Payments don't cover the interest"}>
            {chosen.debtFreeMonth ? <span className="num">{formatMonthLabel(chosen.debtFreeMonth)}</span> : <span className="text-warning">Never</span>}
          </Stat>
          <Stat label="Interest ahead" hint={chosen.debtFreeMonth ? <>Total paid {formatCents(chosen.totalPaidCents, { currency, hideCents: true })}</> : "Over 50 years and counting"}>
            <Money cents={chosen.totalInterestCents} currency={currency} hideCents />
          </Stat>
          <Stat
            label="Saved vs minimums"
            hint={
              !extraCents && !lumpCents && !hasLumps
                ? "Add an extra payment to compare"
                : sooner != null
                  ? sooner > 0
                    ? `debt-free ${formatMonths(sooner)} sooner`
                    : "same finish"
                  : minimums && !minimums.debtFreeMonth
                    ? "Minimums alone never pay it all"
                    : undefined
            }
          >
            {savedInterest != null ? <Money cents={savedInterest} currency={currency} hideCents /> : <span className="text-muted-foreground">—</span>}
          </Stat>
        </div>
      )}

      <Card className="mb-6 gap-4">
        <CardHeader>
          <CardTitle>Your debts</CardTitle>
          <CardDescription>
            {missing.length === 1
              ? "1 needs a rate and payment before it can be planned."
              : missing.length
                ? `${missing.length} need a rate and payment before they can be planned.`
                : "Pick one to see what an extra payment does to it."}
          </CardDescription>
          {hasMortgage && (
            <CardAction>
              <div className="flex items-center gap-2">
                <Switch id="mortgages" checked={mortgages} onCheckedChange={setMortgages} />
                <Label htmlFor="mortgages" className="text-sm font-normal">
                  Mortgage in the plan
                </Label>
              </div>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="@container">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Debt</TableHead>
                <TableHead className="text-right">Owed</TableHead>
                <TableHead className="hidden text-right @md:table-cell">Rate</TableHead>
                <TableHead className="hidden text-right @2xl:table-cell">Payment</TableHead>
                <TableHead className="hidden @3xl:table-cell">On its own</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.debts.map((d) => {
                const det = d.details;
                const plannable = eligible.includes(d);
                const isSelected = selected?.id === d.id;
                const solo = alone.get(d.id);
                const otherCurrency = d.currency !== currency;
                return (
                  <TableRow key={d.id} data-state={isSelected ? "selected" : undefined}>
                    <TableCell className="max-w-0 min-w-32">
                      {plannable ? (
                        <button type="button" className="block w-full truncate text-left font-medium hover:underline" aria-pressed={isSelected} onClick={() => setSelectedId(d.id)}>
                          {d.name}
                        </button>
                      ) : (
                        <span className="block truncate font-medium">{d.name}</span>
                      )}
                      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                        <span className="truncate">
                          {[DEBT_KIND_LABELS[d.kind], d.institution, d.mask && `···· ${d.mask}`].filter(Boolean).join(" · ")}
                        </span>
                        {d.owedCents <= 0 && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">Paid off</Badge>}
                        {det?.paidInFull && d.owedCents > 0 && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">Paid in full monthly</Badge>}
                        {plannable && !planned.includes(d) && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">Not in the plan</Badge>}
                        {otherCurrency && d.owedCents > 0 && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{d.currency}: not in the plan</Badge>}
                        {det?.introAprMilli != null && det.introThrough && (
                          <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                            {formatApr(det.introAprMilli)} through {monthName(det.introThrough)}
                          </Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {d.owedCents > 0 ? <Money cents={d.owedCents} currency={d.currency} hideCents /> : <span className="text-muted-foreground">—</span>}
                      {det && !det.paidInFull && <span className="num block text-xs text-muted-foreground @md:hidden">{formatApr(det.aprMilli)}</span>}
                    </TableCell>
                    <TableCell className="num hidden text-right @md:table-cell">
                      {det && !det.paidInFull ? formatApr(det.aprMilli) : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="hidden text-right @2xl:table-cell">
                      {det && !det.paidInFull ? (
                        <>
                          <Money cents={det.paymentCents} currency={d.currency} />
                          {det.escrowCents ? (
                            <span className="block text-xs text-muted-foreground">
                              + <span className="num">{formatCents(det.escrowCents, { currency: d.currency })}</span> escrow
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-sm @3xl:table-cell">
                      {plannable && solo ? <Payoff month={solo.payoffMonth} months={solo.months} /> : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      {d.canEdit ? (
                        det ? (
                          <Button variant="ghost" size="icon-sm" aria-label={`Edit the details of ${d.name}`} onClick={() => setEditing(d)}>
                            <Pencil />
                          </Button>
                        ) : (
                          <Button variant="outline" size="sm" onClick={() => setEditing(d)}>
                            Add details
                          </Button>
                        )
                      ) : !det ? (
                        <span className="text-xs whitespace-nowrap text-muted-foreground">No details</span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="mb-6 gap-4">
        <CardHeader>
          <CardTitle>Payoff plan</CardTitle>
          <CardDescription>
            {plans
              ? STRATEGY_TEXT[strategy]
              : eligible.length
                ? "Turn on “Mortgage in the plan”, or add a rate and payment to another debt."
                : "Add a rate and payment to a debt to plan its payoff."}
          </CardDescription>
        </CardHeader>
        {plans && chosen && (
          <CardContent className="grid gap-5">
            <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
              <div className="grid gap-1">
                <span className="text-xs text-muted-foreground">Order</span>
                <ToggleGroup type="single" size="sm" value={strategy} onValueChange={(v) => v && setStrategy(v as Strategy)} aria-label="Payoff order">
                  <ToggleGroupItem value="avalanche" className="px-3 text-xs">
                    Avalanche
                  </ToggleGroupItem>
                  <ToggleGroupItem value="snowball" className="px-3 text-xs">
                    Snowball
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <AmountInput id="plan-extra" label="Extra each month" value={extraText} onChange={setExtraText} currency={currency} />
              <AmountInput id="plan-lump" label="One-time payment now" value={lumpText} onChange={setLumpText} currency={currency} />
              <div className="text-xs text-muted-foreground">
                Monthly budget{" "}
                <span className="num text-foreground">
                  {formatCents(sumCents(planned.map((d) => d.details!.paymentCents)) + extraCents, { currency })}
                </span>
              </div>
            </div>

            <BonusLine on={countBonuses} onChange={setCountBonuses} bonuses={bonuses} ids={planIds} thisMonth={thisMonth} currency={currency} plan={chosen} without={bare?.[strategy] ?? chosen} />

            <PlanChart plans={plans} strategy={strategy} first={first} currency={currency} />

            <div className="grid gap-6 xl:grid-cols-2">
              <div className="@container">
                <h3 className="mb-1 text-sm font-medium">Side by side</h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Plan</TableHead>
                      <TableHead>Debt-free</TableHead>
                      <TableHead className="text-right">Interest</TableHead>
                      <TableHead className="hidden text-right @md:table-cell">Total paid</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {SERIES.map((s) => {
                      const r = plans[s.key];
                      return (
                        <TableRow key={s.key} data-state={s.key === strategy ? "selected" : undefined}>
                          <TableCell>
                            <LegendItem color={s.color} shape="line" label={s.label} />
                          </TableCell>
                          <TableCell className="num">{r.debtFreeMonth ? monthName(r.debtFreeMonth) : <span className="text-warning">Never</span>}</TableCell>
                          <TableCell className="text-right">{r.debtFreeMonth ? <Money cents={r.totalInterestCents} currency={currency} hideCents /> : "—"}</TableCell>
                          <TableCell className="hidden text-right @md:table-cell">{r.debtFreeMonth ? <Money cents={r.totalPaidCents} currency={currency} hideCents /> : "—"}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div>
                <h3 className="mb-1 text-sm font-medium">Payoff order</h3>
                <ol className="divide-y divide-hairline">
                  {chosen.order.map((id, k) => {
                    const d = byId.get(id)!;
                    const o = chosen.debts.find((x) => x.id === id)!;
                    return (
                      <li key={id} className="flex items-center gap-3 py-2 text-sm">
                        <span className="num w-5 shrink-0 text-xs text-muted-foreground">{k + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{d.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {formatApr(d.details!.aprMilli)}
                            {o.payoffMonth && (
                              <>
                                {" "}
                                · <Money cents={o.interestCents} currency={currency} hideCents /> interest
                              </>
                            )}
                          </span>
                        </span>
                        <span className="text-right text-sm">
                          <Payoff month={o.payoffMonth} months={o.months} />
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
          </CardContent>
        )}
      </Card>

      {selected && whatIf && (
        <Card className="mb-6 gap-4">
          <CardHeader>
            <CardTitle>Pay off {selected.name} sooner</CardTitle>
            <CardDescription>
              {DEBT_KIND_LABELS[selected.kind]} · {formatApr(selected.details!.aprMilli)} ·{" "}
              <span className="num">{formatCents(selected.details!.paymentCents, { currency })}</span> a month
              {selected.details!.escrowCents ? (
                <>
                  {" "}
                  (plus <span className="num">{formatCents(selected.details!.escrowCents, { currency })}</span> escrow, which never lowers the balance)
                </>
              ) : null}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
              <AmountInput id="debt-extra" label="Extra each month" value={debtExtraText} onChange={setDebtExtraText} currency={currency} />
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="As scheduled" hint={whatIf.base.debtFreeMonth ? `in ${formatMonths(whatIf.base.months.length)}` : "Never at this payment"}>
                {whatIf.base.debtFreeMonth ? <span className="num">{monthName(whatIf.base.debtFreeMonth)}</span> : <span className="text-warning">Never</span>}
              </Stat>
              <Stat label="Interest as scheduled">
                {whatIf.base.debtFreeMonth ? <Money cents={whatIf.base.totalInterestCents} currency={currency} hideCents /> : <span className="text-muted-foreground">—</span>}
              </Stat>
              <Stat
                label={whatIfLabel}
                hint={
                  whatIf.extra.debtFreeMonth && whatIf.base.debtFreeMonth && showWhatIf
                    ? `${formatMonths(whatIf.base.months.length - whatIf.extra.months.length)} sooner`
                    : showWhatIf
                      ? undefined
                      : "Type an extra amount"
                }
              >
                {showWhatIf && whatIf.extra.debtFreeMonth ? <span className="num">{monthName(whatIf.extra.debtFreeMonth)}</span> : <span className="text-muted-foreground">—</span>}
              </Stat>
              <Stat label="Interest saved">
                {showWhatIf && whatIf.extra.debtFreeMonth && whatIf.base.debtFreeMonth ? (
                  <Money cents={whatIf.base.totalInterestCents - whatIf.extra.totalInterestCents} currency={currency} hideCents />
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </Stat>
            </div>
            <div className="grid gap-3 lg:grid-cols-[1fr_11rem]">
              <WhatIfChart base={whatIf.base} extra={whatIf.extra} first={first} currency={currency} showExtra={showWhatIf} label={whatIfLabel} />
              <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs lg:flex-col lg:pt-2">
                <li>
                  <LegendItem color="var(--muted-foreground)" shape="line" label="As scheduled" />
                </li>
                {showWhatIf && (
                  <li>
                    <LegendItem color="var(--networth)" shape="line" label={whatIfLabel} />
                  </li>
                )}
              </ul>
            </div>
            {(debtExtraCents > 0 ? whatIf.extra : whatIf.base).months.length > 0 && (
              <div>
                <h3 className="mb-1 text-sm font-medium">By year{debtExtraCents > 0 ? ", with the extra" : ""}</h3>
                <YearTable result={debtExtraCents > 0 ? whatIf.extra : whatIf.base} currency={currency} />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Interest is charged each month at the rate ÷ 12 on what&apos;s owed, then the payment comes off, the way lenders amortize
        loans (a card charges daily, so its real figure can differ a little). Payments start next month and stay as entered: a
        card&apos;s minimum doesn&apos;t shrink with its balance. In a plan the monthly budget stays the sum of every payment plus your
        extra, so when a debt is paid off its payment rolls on to the next. Minimums only pays each debt its own payment and nothing
        more. Rates and payments are what you entered: a variable rate (a card, a HELOC) is planned at today&apos;s rate, so update it
        when it changes. Nothing here moves money.
      </p>

      {editing && <DebtDetailsDialog debt={editing} open onOpenChange={(o) => !o && setEditing(null)} />}
    </>
  );
}
