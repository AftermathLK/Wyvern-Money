"use client";

import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useDeferredValue, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { CATEGORICAL } from "@/components/charts/palette";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { StatTile } from "@/components/reports/stat-tile";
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
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deleteRetirementPlanAction, saveRetirementPlanAction } from "@/lib/actions/retirement";
import { callAction } from "@/lib/call-action";
import type { RetirementPageData, SavedRetirementPlan } from "@/lib/data/retirement";
import {
  earliestRetirement,
  lastingSpending,
  PLAN_NAME_MAX,
  planProblem,
  project,
  RETIREMENT_PLANS_MAX,
  rateText,
  simulate,
  startOf,
  type Projection,
  type RetirementPlan,
  type Simulation,
} from "@/lib/finance/retirement";
import { formatCents, type Cents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";
import { PlanningNav } from "./planning-nav";
import { ChanceCard, chanceText, type Chance } from "./retirement-chance";
import { SavingsChart, type SavingsSeries } from "./retirement-chart";
import { draftOf, newDraft, readDraft, RetirementInputs, type Draft } from "./retirement-inputs";

type Units = "today" | "future";

interface Outcome {
  start: Cents;
  projection: Projection;
  lasting: Cents | null;
  earliest: number | null;
}

function outcomeOf(plan: RetirementPlan, start: Cents, thisYear: number): Outcome {
  return {
    start,
    projection: project(plan, start, thisYear),
    lasting: lastingSpending(plan, start, thisYear),
    earliest: earliestRetirement(plan, start, thisYear),
  };
}

/** Every plan on the page is run with the same seed, so they meet the same markets. */
function chanceOf(plan: RetirementPlan, start: Cents, thisYear: number, seed: number): Chance {
  return { plan, projection: project(plan, start, thisYear), sim: simulate(plan, start, thisYear, seed) };
}

interface ComparedPlan {
  saved: SavedRetirementPlan;
  color: string;
  plan: RetirementPlan;
  outcome: Outcome | null;
  /** Null until the browser has run the markets. */
  sim: Simulation | null;
}

/** Objects with their keys in one order, so two plans compare equal however they were stored. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]));
  return v;
}
const samePlan = (a: RetirementPlan, b: RetirementPlan) =>
  JSON.stringify(canon({ ...a, accountIds: [...a.accountIds].sort() })) === JSON.stringify(canon({ ...b, accountIds: [...b.accountIds].sort() }));

/** The savings line, today first, in the chosen units. */
function pointsOf(o: Outcome, units: Units) {
  const p = o.projection;
  return [
    { age: p.currentAge, year: p.rows[0]?.year ?? 0, value: o.start },
    ...p.rows.map((r) => ({ age: r.age + 1, year: r.year + 1, value: units === "today" ? r.end / r.deflator : r.end })),
  ];
}

const nextName = (plans: SavedRetirementPlan[]) => {
  for (let n = 1; ; n++) if (!plans.some((p) => p.name === `Plan ${n}`)) return `Plan ${n}`;
};

/** `note`: accounts a plan can't start from (`OtherCurrencyNote`). */
export function RetirementView({ data, currency, note }: { data: RetirementPageData; currency: string; note?: React.ReactNode }) {
  const { plans, thisYear } = data;
  const visible = useMemo(() => new Set(data.accounts.map((a) => a.id)), [data.accounts]);
  // A saved plan counts only the accounts its owner still sees.
  const usable = (p: RetirementPlan): RetirementPlan => ({ ...p, accountIds: p.accountIds.filter((id) => visible.has(id)) });
  const [selected, setSelected] = useState<string | null>(plans[0]?.id ?? null);
  const saved = plans.find((p) => p.id === selected) ?? null;
  const [draft, setDraft] = useState<Draft>(() => (saved ? draftOf(saved.name, usable(saved.plan)) : newDraft(data, nextName(plans))));
  const [units, setUnits] = useState<Units>("today");
  /** Which simulated markets: the same number, the same markets. */
  const [seed, setSeed] = useState(1);
  const [removing, setRemoving] = useState<SavedRetirementPlan | null>(null);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  const { plan, bad } = readDraft(draft, thisYear);
  const problem = plan ? planProblem(plan, thisYear) : null;
  const planKey = plan ? JSON.stringify(plan) : "";
  const outcome = useMemo(() => (plan && !problem ? outcomeOf(plan, startOf(plan, data.accounts), thisYear) : null), [planKey, problem, data.accounts, thisYear]); // eslint-disable-line react-hooks/exhaustive-deps
  // Thousands of markets take a moment: typing never waits for them, and the server never runs them (the first render
  // has none; the browser works them out right after).
  const simKey = useDeferredValue(outcome ? planKey : "", "");
  const chance = useMemo(() => {
    if (!simKey) return null;
    const p = JSON.parse(simKey) as RetirementPlan;
    return chanceOf(p, startOf(p, data.accounts), thisYear, seed);
  }, [simKey, data.accounts, thisYear, seed]);
  const simsReady = useDeferredValue(true, false);
  const name = draft.name.replace(/\s+/g, " ").trim();
  const dirty = !saved || name !== saved.name || !plan || !samePlan(plan, saved.plan);
  const colorOf = (id: string | null) => CATEGORICAL[Math.max(0, id ? plans.findIndex((p) => p.id === id) : plans.length) % CATEGORICAL.length];
  const missing = saved ? saved.plan.accountIds.filter((id) => !visible.has(id)).length : 0;

  function pick(id: string | null) {
    const p = plans.find((x) => x.id === id);
    setSelected(p?.id ?? null);
    setDraft(p ? draftOf(p.name, usable(p.plan)) : newDraft(data, nextName(plans)));
  }

  function save(asNew: boolean) {
    if (!plan || problem) return;
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveRetirementPlanAction({ id: asNew ? null : (saved?.id ?? null), name, plan }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSelected(res.data.id);
      toast.success(asNew || !saved ? `Saved ${name}.` : `${name} saved.`);
    });
  }

  const money = (c: number) => formatCents(Math.round(c), { currency, hideCents: true });
  const inUnits = (nominal: number, real: number) => (units === "today" ? real : nominal);
  const compared = useMemo<ComparedPlan[]>(
    () =>
      plans.length < 2
        ? []
        : plans.map((saved, i) => {
            const plan = { ...saved.plan, accountIds: saved.plan.accountIds.filter((id) => visible.has(id)) };
            const ok = !planProblem(plan, thisYear);
            const start = startOf(plan, data.accounts);
            return {
              saved,
              color: CATEGORICAL[i % CATEGORICAL.length],
              plan,
              outcome: ok ? outcomeOf(plan, start, thisYear) : null,
              sim: ok && simsReady ? simulate(plan, start, thisYear, seed) : null,
            };
          }),
    [plans, visible, data.accounts, thisYear, seed, simsReady],
  );

  return (
    <>
      <PageHeader title="Planning" description="Just for you · retirement" />
      <PlanningNav />
      {note}

      <div className="grid gap-6">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Your plans">
          {plans.map((p, i) => (
            <Button key={p.id} variant={p.id === selected ? "secondary" : "ghost"} size="sm" aria-pressed={p.id === selected} onClick={() => pick(p.id)}>
              <span className="size-2 rounded-full" style={{ background: CATEGORICAL[i % CATEGORICAL.length] }} aria-hidden />
              {p.name}
            </Button>
          ))}
          {selected === null && plans.length > 0 && (
            <Button variant="secondary" size="sm" aria-pressed>
              <span className="size-2 rounded-full" style={{ background: colorOf(null) }} aria-hidden />
              New plan
            </Button>
          )}
          {selected !== null && plans.length < RETIREMENT_PLANS_MAX && (
            <Button variant="outline" size="sm" onClick={() => pick(null)}>
              <Plus /> New plan
            </Button>
          )}
          {plans.length >= RETIREMENT_PLANS_MAX && <span className="text-xs text-muted-foreground">Three plans at most.</span>}
        </div>

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <Card className={cn(pending && "opacity-60")}>
            <CardHeader>
              <CardTitle>Your assumptions</CardTitle>
              <CardDescription>Amounts in today&apos;s money.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
              <RetirementInputs draft={draft} set={setDraft} bad={bad} data={data} currency={currency} />
              <div className="grid gap-2 border-t border-hairline pt-4">
                <Label htmlFor="ret-name" className="text-xs font-normal text-muted-foreground">
                  Plan name
                </Label>
                <Input id="ret-name" value={draft.name} maxLength={PLAN_NAME_MAX} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-invalid={!name || undefined} className="h-8" />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={pending || !plan || !!problem || !name || !dirty || (!saved && plans.length >= RETIREMENT_PLANS_MAX)} onClick={() => save(false)}>
                    {saved ? "Save changes" : "Save plan"}
                  </Button>
                  {saved && plans.length < RETIREMENT_PLANS_MAX && (
                    <Button size="sm" variant="outline" disabled={pending || !plan || !!problem || !name} onClick={() => save(true)}>
                      Save as a new plan
                    </Button>
                  )}
                  {saved && (
                    <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={pending} onClick={() => setRemoving(saved)}>
                      <Trash2 /> Remove
                    </Button>
                  )}
                </div>
                {saved && dirty && plan && <p className="text-xs text-muted-foreground">Changed since it was saved.</p>}
                {missing > 0 && (
                  <p className="text-xs text-warning">
                    {missing === 1 ? "An account" : `${missing} accounts`} this plan was saved with {missing === 1 ? "is" : "are"} no longer one you see, so{" "}
                    {missing === 1 ? "it isn't" : "they aren't"} counted.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>

          <div className="grid min-w-0 gap-6">
            {!outcome ? (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  {!draft.birthYear.trim()
                    ? "Type the year you were born to see where your savings go."
                    : (problem ?? "Fix the fields marked in red to see where your savings go.")}
                </CardContent>
              </Card>
            ) : (
              <Results
                outcome={outcome}
                plan={plan!}
                units={units}
                setUnits={setUnits}
                currency={currency}
                color={colorOf(selected)}
                money={money}
                inUnits={inUnits}
                chance={chance}
                stale={simKey !== planKey}
                onOtherMarkets={() => setSeed((n) => n + 1)}
              />
            )}
          </div>
        </div>

        {compared.length > 0 && <Compare results={compared} units={units} currency={currency} money={money} />}

        <p className="max-w-3xl text-xs text-muted-foreground">
          An estimate of where your own assumptions lead, not a forecast or advice. Returns, their ups and downs, inflation and spending are
          yours to set. The figures above the chance card use the average return every year; the card draws years around it. Amounts are
          before taxes. Savings grow over each year and money moves at its end. Nobody else in the household sees your plans.
        </p>
      </div>

      {removing && <RemovePlan plan={removing} onClose={() => setRemoving(null)} onRemoved={() => pick(plans.find((p) => p.id !== removing.id)?.id ?? null)} />}
    </>
  );
}

function Results({
  outcome,
  plan,
  units,
  setUnits,
  currency,
  color,
  money,
  inUnits,
  chance,
  stale,
  onOtherMarkets,
}: {
  outcome: Outcome;
  plan: RetirementPlan;
  units: Units;
  setUnits: (u: Units) => void;
  currency: string;
  color: string;
  money: (c: number) => string;
  inUnits: (nominal: number, real: number) => number;
  chance: Chance | null;
  stale: boolean;
  onOtherMarkets: () => void;
}) {
  const p = outcome.projection;
  const retireYear = plan.birthYear + plan.retireAge;
  const series: SavingsSeries[] = [{ key: "plan", label: "Savings", color, points: pointsOf(outcome, units), retireAge: plan.retireAge }];
  const unitsNote = units === "today" ? "today's money" : "money of the day";

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="At retirement" sub={p.atRetirement ? `at ${plan.retireAge}, in ${retireYear}` : "retired already"}>
          {p.atRetirement ? <Money cents={Math.round(inUnits(p.atRetirement.nominal, p.atRetirement.real))} currency={currency} hideCents /> : money(outcome.start)}
        </StatTile>
        <StatTile
          label="Savings last"
          sub={p.runsOutAge === null ? `${money(inUnits(p.atEnd.nominal, p.atEnd.real))} left at ${plan.endAge}` : `short from ${plan.birthYear + p.runsOutAge}`}
        >
          {p.runsOutAge === null ? <span>To {plan.endAge}</span> : <span className="text-warning">Until {p.runsOutAge}</span>}
        </StatTile>
        <StatTile label="Spending that lasts" sub={outcome.lasting === null ? "an event alone runs it out" : `a year, to age ${plan.endAge}`}>
          {outcome.lasting === null ? <span className="text-muted-foreground">None</span> : <Money cents={outcome.lasting} currency={currency} hideCents />}
        </StatTile>
        <StatTile label="Earliest age it lasts" sub={`at ${money(plan.spendingCents)} a year`}>
          {outcome.earliest === null ? <span className="text-muted-foreground">None</span> : <span className="num">{outcome.earliest}</span>}
        </StatTile>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Savings by age</CardTitle>
          <CardDescription>In {unitsNote}.</CardDescription>
          <CardAction>
            <ToggleGroup type="single" size="sm" variant="outline" value={units} onValueChange={(v) => v && setUnits(v as Units)} aria-label="Dollars of">
              <ToggleGroupItem value="today" className="px-2.5 text-xs">
                Today&apos;s
              </ToggleGroupItem>
              <ToggleGroupItem value="future" className="px-2.5 text-xs">
                Of the day
              </ToggleGroupItem>
            </ToggleGroup>
          </CardAction>
        </CardHeader>
        <CardContent>
          <SavingsChart series={series} currency={currency} label={`Savings by age, in ${unitsNote}`} />
        </CardContent>
      </Card>

      <ChanceCard
        chance={chance}
        stale={stale}
        today={units === "today"}
        color={color}
        currency={currency}
        money={money}
        onOtherMarkets={onOtherMarkets}
      />

      <YearTable outcome={outcome} units={units} money={money} />
    </>
  );
}

function YearTable({ outcome, units, money }: { outcome: Outcome; units: Units; money: (c: number) => string }) {
  const [open, setOpen] = useState(false);
  const rows = outcome.projection.rows;
  const hasEvents = rows.some((r) => r.events !== 0);
  const hasIncome = rows.some((r) => r.income !== 0);
  const inflation = rows.length ? rows[0].deflator : 1;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card>
        <CardHeader>
          <CardTitle>Year by year</CardTitle>
          <CardDescription>Each year from now to the end of the plan.</CardDescription>
          <CardAction>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" aria-expanded={open}>
                {open ? "Hide" : "Show"} <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
              </Button>
            </CollapsibleTrigger>
          </CardAction>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="@container">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Age</TableHead>
                  <TableHead className="hidden @xl:table-cell">Year</TableHead>
                  <TableHead className="hidden text-right @3xl:table-cell">Start</TableHead>
                  <TableHead className="text-right">Put in</TableHead>
                  {hasIncome && <TableHead className="hidden text-right @2xl:table-cell">Income</TableHead>}
                  <TableHead className="text-right">Spent</TableHead>
                  {hasEvents && <TableHead className="hidden text-right @2xl:table-cell">Events</TableHead>}
                  <TableHead className="hidden text-right @3xl:table-cell">Growth</TableHead>
                  <TableHead className="text-right">End</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  // Start of the year is worth one year's less inflation than its end.
                  const at = (v: number, start = false) => (units === "today" ? v / (start ? r.deflator / inflation : r.deflator) : v);
                  const growth = at(r.end) - at(r.start, true) - at(r.contribution) - at(r.income) - at(r.events) + at(r.spending) - at(r.shortfall);
                  return (
                    <TableRow key={r.age} className={cn(r.age === rows.find((x) => x.retired)?.age && "border-t-2 border-t-border")}>
                      <TableCell className="num">{r.age}</TableCell>
                      <TableCell className="num hidden text-muted-foreground @xl:table-cell">{r.year}</TableCell>
                      <TableCell className="num hidden text-right @3xl:table-cell">{money(at(r.start, true))}</TableCell>
                      <TableCell className="num text-right">{r.contribution ? money(at(r.contribution)) : "—"}</TableCell>
                      {hasIncome && <TableCell className="num hidden text-right @2xl:table-cell">{r.income ? money(at(r.income)) : "—"}</TableCell>}
                      <TableCell className="num text-right">{r.spending ? money(at(r.spending)) : "—"}</TableCell>
                      {hasEvents && <TableCell className="num hidden text-right @2xl:table-cell">{r.events ? money(at(r.events)) : "—"}</TableCell>}
                      <TableCell className="num hidden text-right @3xl:table-cell">{money(growth)}</TableCell>
                      <TableCell className="num text-right">
                        {money(at(r.end))}
                        {r.shortfall > 0 && <div className="text-xs text-warning">short {money(at(r.shortfall))}</div>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

function Compare({ results, units, currency, money }: { results: ComparedPlan[]; units: Units; currency: string; money: (c: number) => string }) {
  const series: SavingsSeries[] = results
    .filter((r) => r.outcome)
    .map((r) => ({ key: r.saved.id, label: r.saved.name, color: r.color, points: pointsOf(r.outcome!, units), retireAge: r.plan.retireAge }));
  const unitsNote = units === "today" ? "today's money" : "money of the day";
  const rows: { label: string; cell: (r: (typeof results)[number]) => React.ReactNode }[] = [
    { label: "Retire at", cell: (r) => r.plan.retireAge },
    { label: "Savings today", cell: (r) => money(r.outcome!.start) },
    { label: "Put in a year", cell: (r) => money(r.plan.contributionCents) },
    { label: "Spend a year", cell: (r) => money(r.plan.spendingCents) },
    {
      label: "Returns",
      cell: (r) =>
        `${rateText(r.plan.returnBps)}% ± ${rateText(r.plan.volatilityBps)} → ${rateText(r.plan.retiredReturnBps)}% ± ${rateText(r.plan.retiredVolatilityBps)}`,
    },
    {
      label: "At retirement",
      cell: (r) => (r.outcome!.projection.atRetirement ? money(units === "today" ? r.outcome!.projection.atRetirement.real : r.outcome!.projection.atRetirement.nominal) : "—"),
    },
    {
      label: "Savings last",
      cell: (r) =>
        r.outcome!.projection.runsOutAge === null ? `to ${r.plan.endAge}` : <span className="text-warning">until {r.outcome!.projection.runsOutAge}</span>,
    },
    { label: "Spending that lasts", cell: (r) => (r.outcome!.lasting === null ? "None" : money(r.outcome!.lasting)) },
    { label: "Earliest age it lasts", cell: (r) => r.outcome!.earliest ?? "None" },
    { label: "Chance savings last", cell: (r) => (r.sim ? chanceText(r.sim.lastsShare) : "…") },
  ];
  const ok = results.filter((r) => r.outcome);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your plans side by side</CardTitle>
        <CardDescription>As saved, in {unitsNote}.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 @container">
        {series.length > 0 && <SavingsChart series={series} currency={currency} label={`Your plans' savings by age, in ${unitsNote}`} />}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              {ok.map((r) => (
                <TableHead key={r.saved.id} className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-0.5 w-3 rounded-full" style={{ background: r.color }} aria-hidden />
                    {r.saved.name}
                  </span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.label}>
                <TableCell className="text-muted-foreground">{row.label}</TableCell>
                {ok.map((r) => (
                  <TableCell key={r.saved.id} className="num text-right">
                    {row.cell(r)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {ok.length < results.length && <p className="text-xs text-muted-foreground">A plan whose ages no longer work this year is left out.</p>}
      </CardContent>
    </Card>
  );
}

function RemovePlan({ plan, onClose, onRemoved }: { plan: SavedRetirementPlan; onClose: () => void; onRemoved: () => void }) {
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {plan.name}?</AlertDialogTitle>
          <AlertDialogDescription>Its assumptions go. Your accounts and everything else stay as they are.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              startTransition(async () => {
                const res = await callAction(() => deleteRetirementPlanAction({ id: plan.id }));
                if (!res.ok) toast.error(res.error);
                else {
                  toast.success(`${plan.name} removed.`);
                  onRemoved();
                  onClose();
                }
              });
            }}
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
