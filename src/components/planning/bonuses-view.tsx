"use client";

import { CalendarCheck, CreditCard, Gift, ListOrdered, MoreHorizontal, Pencil, Plus, Target, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { bonusUsedAction, deleteBonusAction } from "@/lib/actions/bonuses";
import { callAction } from "@/lib/call-action";
import type { BonusesPageData, BonusPlace } from "@/lib/data/bonuses";
import { addMonths, dayLabel, formatMonthLabel, type ISOMonth } from "@/lib/dates";
import { bonusTotals, nextBonusMonth, placeKey, type PlannedBonus } from "@/lib/finance/bonuses";
import type { BonusMonth } from "@/lib/finance/past-bonuses";
import { sumCents, type Cents } from "@/lib/money";
import { useSaveOnce } from "@/lib/use-save-once";
import { cn } from "@/lib/utils";
import { BonusDialog, draftOf, emptyBonus, type BonusDraft } from "./bonus-dialog";
import { PlanningNav } from "./planning-nav";

const monthOf = (m: ISOMonth) => formatMonthLabel(m, "short");
const monthName = (m: ISOMonth) => formatMonthLabel(m).split(" ")[0];
const PLACE_ICON = { plan: ListOrdered, debt: CreditCard, goal: Target };

export function BonusesView({ data, currency }: { data: BonusesPageData; currency: string }) {
  const [draft, setDraft] = useState<BonusDraft | null>(null);
  const [removing, setRemoving] = useState<PlannedBonus | null>(null);
  const { bonuses, places, past, thisMonth } = data;
  const totals = bonusTotals(bonuses, thisMonth);
  // Soonest first; the ones whose month has passed at the end.
  const sorted = [...bonuses].sort((a, b) => (nextBonusMonth(a, thisMonth) ?? "9999").localeCompare(nextBonusMonth(b, thisMonth) ?? "9999"));
  const planned = new Set(bonuses.map((b) => nextBonusMonth(b, thisMonth)));
  const addButton = (
    <Button size="sm" onClick={() => setDraft(emptyBonus)}>
      <Plus /> Add a bonus
    </Button>
  );

  return (
    <>
      <PageHeader title="Planning" description="Just for you · bonuses" actions={addButton} />
      <PlanningNav />

      <div className="grid gap-6">
        {bonuses.length === 0 ? (
          <Empty className="rounded-xl border border-hairline">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Gift />
              </EmptyMedia>
              <EmptyTitle>No bonuses planned</EmptyTitle>
              <EmptyDescription>
                Expecting a bonus, incentive pay or a tax refund? Put parts of it toward a debt or a goal, and Debt payoff and Goals count
                it in its month. Nobody else in the household sees it.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>{addButton}</EmptyContent>
          </Empty>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Next 12 months" sub={`${totals.count} ${totals.count === 1 ? "bonus" : "bonuses"} planned`}>
                <Money cents={totals.cents} currency={currency} hideCents />
              </StatTile>
              <StatTile label="To debts" sub="in Debt payoff">
                <Amount cents={totals.debtCents} currency={currency} />
              </StatTile>
              <StatTile label="To goals" sub="in Goals">
                <Amount cents={totals.goalCents} currency={currency} />
              </StatTile>
              <StatTile label="Not planned" sub="yours to decide">
                <Amount cents={totals.openCents} currency={currency} />
              </StatTile>
            </div>
            <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
              {sorted.map((b) => (
                <BonusCard key={b.id} b={b} places={places} thisMonth={thisMonth} currency={currency} onEdit={() => setDraft(draftOf(b, thisMonth))} onRemove={() => setRemoving(b)} />
              ))}
            </div>
          </>
        )}

        {past.length > 0 && <FromPaystubs past={past} planned={planned} currency={currency} onPlan={setDraft} />}

        <p className="max-w-3xl text-xs text-muted-foreground">
          Debt payoff and Goals count these amounts in their months until you change or remove them, only in what you see. One that comes
          every year counts every year. Once it has come and you&apos;ve paid the debt or moved the money, mark it used, so it isn&apos;t
          counted on top of the new balance. Nothing here moves money, and the cash-flow forecast leaves bonuses out.
        </p>
      </div>

      {draft && <BonusDialog key={draft.id ?? `new:${draft.month}`} draft={draft} onClose={() => setDraft(null)} places={places} thisMonth={thisMonth} currency={currency} />}
      {removing && <RemoveBonus bonus={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function Amount({ cents, currency }: { cents: Cents; currency: string }) {
  return cents > 0 ? <Money cents={cents} currency={currency} hideCents /> : <span className="text-muted-foreground">—</span>;
}

function BonusCard({ b, places, thisMonth, currency, onEdit, onRemove }: { b: PlannedBonus; places: BonusPlace[]; thisMonth: ISOMonth; currency: string; onEdit: () => void; onRemove: () => void }) {
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();
  const next = nextBonusMonth(b, thisMonth);
  // From the month before it's expected: bonuses come early too.
  const canBeUsed = !next || next <= addMonths(thisMonth, 1);
  const byKey = new Map(places.map((p) => [placeKey(p), p]));
  const left = b.amountCents - sumCents(b.parts.map((p) => p.cents));

  function used() {
    startTransition(async () => {
      const res = await saveOnce((saveId) => bonusUsedAction({ id: b.id }, saveId));
      if (!res.ok) toast.error(res.error);
      else toast.success(res.data.next ? `${b.name} is next counted in ${formatMonthLabel(res.data.next)}.` : `${b.name} is used and off the list.`);
    });
  }

  return (
    <Card className={cn("gap-4", pending && "opacity-60")}>
      <CardHeader>
        <CardTitle className="truncate">{b.name}</CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-x-1.5">
          {next ? <span className="num">{formatMonthLabel(next)}</span> : <span className="text-warning">{formatMonthLabel(b.month)} has passed</span>}
          {b.yearly && (
            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
              Every year
            </Badge>
          )}
        </CardDescription>
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Options for ${b.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil /> Edit…
              </DropdownMenuItem>
              {canBeUsed && (
                <DropdownMenuItem onSelect={used} disabled={pending}>
                  <CalendarCheck /> Mark used
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                <Trash2 /> Remove…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div>
          <Money cents={b.amountCents} currency={currency} hideCents className="text-2xl font-semibold tracking-tight" />
          <span className="ml-1.5 text-sm text-muted-foreground">to keep</span>
        </div>
        <ul className="grid grid-cols-1 gap-1.5 text-sm">
          {b.parts.map((p) => {
            const place = byKey.get(placeKey(p));
            if (!place) return null;
            const Icon = PLACE_ICON[p.kind];
            const late = !!next && !!place.targetMonth && next >= place.targetMonth;
            return (
              <li key={placeKey(p)} className="flex items-start gap-2">
                <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{place.label}</span>
                  {late && <span className="block text-xs text-warning">due before it comes</span>}
                </span>
                <Money cents={p.cents} currency={currency} hideCents />
              </li>
            );
          })}
          {left > 0 && (
            <li className="flex items-center justify-between gap-2 text-muted-foreground">
              <span>Not planned</span>
              <Money cents={left} currency={currency} hideCents />
            </li>
          )}
        </ul>
        {!next && <p className="text-xs text-muted-foreground">It no longer counts. Mark it used, or edit it to pick a new month.</p>}
      </CardContent>
    </Card>
  );
}

/** The months past bonuses came in, to plan the next one from. */
function FromPaystubs({ past, planned, currency, onPlan }: { past: BonusMonth[]; planned: Set<ISOMonth | null>; currency: string; onPlan: (d: BonusDraft) => void }) {
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle>From your paystubs</CardTitle>
        <CardDescription>
          What past bonuses paid before anything came out, and about what reached the bank (worked out from the usual checks around each).
          A past bonus doesn&apos;t mean there&apos;ll be another.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-hairline">
          {past.map((m) => {
            const last = m.years[0];
            // To the dollar: it's an estimate.
            const start = last.takeHome === null ? null : Math.floor(last.takeHome / 100) * 100;
            return (
              <li key={m.month} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-64">
                  <h3 className="text-sm font-medium">{monthName(m.next)}</h3>
                  <ul className="mt-1 grid gap-1 text-sm">
                    {m.years.map((y) => (
                      <li key={y.year} className="flex flex-wrap items-baseline gap-x-3">
                        <span className="num w-10 text-muted-foreground" title={y.dates.map((d) => dayLabel(d)).join(", ")}>
                          {y.year}
                        </span>
                        <Money cents={y.cents} currency={currency} hideCents />
                        {y.takeHome !== null && (
                          <span className="text-xs text-muted-foreground">
                            about <Money cents={y.takeHome} currency={currency} hideCents /> kept
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex items-center gap-3">
                  {planned.has(m.next) && <span className="text-xs text-muted-foreground">You have one in {monthOf(m.next)}</span>}
                  <Button
                    variant={planned.has(m.next) ? "ghost" : "outline"}
                    size="sm"
                    onClick={() => onPlan({ ...emptyBonus, name: `${monthName(m.next)} bonus`, month: m.next, yearly: m.years.length > 1, amountCents: start })}
                  >
                    <Plus /> {planned.has(m.next) ? "Plan another" : `Plan ${monthOf(m.next)}`}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function RemoveBonus({ bonus, onClose }: { bonus: PlannedBonus; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {bonus.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Debt payoff and Goals stop counting it{bonus.yearly ? ", this time and every year after" : ""}. Your paystubs, debts and goals
            stay as they are.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              startTransition(async () => {
                const res = await callAction(() => deleteBonusAction({ id: bonus.id }));
                if (res.ok) {
                  toast.success(`Removed ${bonus.name}.`);
                  onClose();
                } else toast.error(res.error);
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
