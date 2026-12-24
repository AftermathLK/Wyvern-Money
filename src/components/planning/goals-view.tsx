"use client";

import { Archive, ArchiveRestore, CircleCheck, Clock, Lock, MoreHorizontal, Pencil, Plus, Target, Trash2, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Sparkline } from "@/components/charts/sparkline";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { archiveGoalAction, deleteGoalAction } from "@/lib/actions/goals";
import { callAction } from "@/lib/call-action";
import type { GoalsPageData, GoalView } from "@/lib/data/goals";
import { formatDateShort, formatMonthLabel, type ISOMonth } from "@/lib/dates";
import { repeatLabel, type GoalStatus } from "@/lib/finance/goals";
import { formatBps, formatCents, sumCents } from "@/lib/money";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { GoalDialog } from "./goal-dialog";
import { PlanningNav } from "./planning-nav";

const month = (m: ISOMonth) => formatMonthLabel(m, "short");

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

const STATUS: Record<GoalStatus, { label: string; tone: string; icon: typeof CircleCheck }> = {
  reached: { label: "Reached", tone: "text-inflow", icon: CircleCheck },
  on_track: { label: "On track", tone: "text-muted-foreground", icon: CircleCheck },
  behind: { label: "Behind", tone: "text-warning", icon: TriangleAlert },
  due: { label: "Due now", tone: "text-warning", icon: TriangleAlert },
  open: { label: "No date", tone: "text-muted-foreground", icon: Clock },
  unknown: { label: "Not enough history yet", tone: "text-muted-foreground", icon: Clock },
};

function StatusLine({ status }: { status: GoalStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", s.tone)}>
      <s.icon className="size-3.5" aria-hidden /> {s.label}
    </span>
  );
}

/** What a goal follows, in a few words. */
function trackingText(g: GoalView): string {
  if (g.tracking === "manual") return "Tracked by hand";
  if (g.tracking === "category") {
    return g.category ? `Budget: ${g.category.label}` : "Its category is gone: pick another";
  }
  if (!g.accounts.length) return "No accounts you can see";
  const first = g.accounts[0];
  const name = first.mask ? `${first.name} ···· ${first.mask}` : first.name;
  const more = g.accounts.length > 1 ? ` + ${g.accounts.length - 1} more` : "";
  return `${name}${more}${g.countFrom ? ` · added since ${formatDateShort(g.countFrom)}` : ""}`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function GoalCard({ g, currency, onEdit, onDelete }: { g: GoalView; currency: string; onEdit: () => void; onDelete: () => void }) {
  const [pending, startTransition] = useTransition();
  const s = g.summary;
  const known = g.points.filter((p) => p.cents != null).map((p) => p.cents!);
  const repeats = repeatLabel(g.repeatMonths);
  const bonus = g.planned[0];
  // A ready month after the goal's own month reads as a warning.
  const finishTone = (m: ISOMonth | null) => cn("block text-xs", s.targetMonth && (!m || m > s.targetMonth) ? "text-warning" : "text-muted-foreground");

  function archive() {
    startTransition(async () => {
      const res = await callAction(() => archiveGoalAction({ id: g.id, archived: true }));
      if (res.ok) toast.success(`${g.name} is done. It's listed under Done.`);
      else toast.error(res.error);
    });
  }

  return (
    <Card className={cn("gap-4", pending && "opacity-60")}>
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2">
          <span className="truncate">{g.name}</span>
          {g.scope === "personal" && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Just for you" />}
        </CardTitle>
        <CardDescription className="line-clamp-2" title={trackingText(g)}>
          {trackingText(g)}
        </CardDescription>
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Options for ${g.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil /> Edit…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={archive}>
                <Archive /> Mark done
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 /> Delete…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-2">
          <div className="flex items-end justify-between gap-3">
            <div>
              <Money cents={g.currentCents} currency={currency} hideCents className="text-2xl font-semibold tracking-tight" />
              <span className="ml-1.5 text-sm text-muted-foreground">
                of <Money cents={g.targetCents} currency={currency} hideCents />
              </span>
            </div>
            {known.length >= 2 && <Sparkline points={known} label={`${g.name} over the last 12 months`} className="h-7 w-20 text-muted-foreground" />}
          </div>
          <Progress
            value={s.progressBps / 100}
            aria-label={`${formatBps(s.progressBps, { digits: 0 })} of ${g.name}`}
            className={cn("h-2", s.status === "reached" && "[&>[data-slot=progress-indicator]]:bg-inflow")}
          />
          <div className="flex items-center justify-between gap-3">
            <StatusLine status={s.status} />
            <span className="num text-xs text-muted-foreground">{formatBps(s.progressBps, { digits: 0 })}</span>
          </div>
        </div>

        <dl className="grid gap-1.5">
          {s.targetMonth && (
            <Row label="Ready by">
              <span className="num">{month(s.targetMonth)}</span>
              {repeats && (
                <Badge variant="outline" className="ml-1.5 h-4 px-1.5 text-[10px]">
                  {repeats}
                </Badge>
              )}
            </Row>
          )}
          {s.remainingCents > 0 && (
            <Row label="Still to go">
              <Money cents={s.remainingCents} currency={currency} hideCents />
            </Row>
          )}
          {s.remainingCents > 0 && s.neededCents != null && s.monthsLeft != null && (
            <Row label="Needed">
              {s.neededCents > 0 ? (
                <>
                  <Money cents={s.neededCents} currency={currency} /> a month <span className="text-muted-foreground">· {s.monthsLeft} left</span>
                </>
              ) : (
                "nothing more"
              )}
            </Row>
          )}
          {s.remainingCents > 0 && bonus && (
            <Row label="Your bonus">
              <Money cents={bonus.cents} currency={currency} hideCents /> in {month(bonus.month)}
              {s.targetMonth && bonus.month >= s.targetMonth ? (
                <span className="block text-xs text-warning">after it&apos;s due</span>
              ) : (
                <span className="block text-xs text-muted-foreground">
                  {!s.pace && !g.monthlyCents && s.plannedFinish ? `ready ${month(s.plannedFinish)}` : g.planned.length > 1 ? "then more later" : "counted for you alone"}
                </span>
              )}
            </Row>
          )}
          {s.remainingCents > 0 && s.pace && (
            <Row label={`Pace (${s.pace.months} mo)`}>
              <Money cents={s.pace.cents} currency={currency} signDisplay="always" /> a month
              <span className={finishTone(s.paceFinish)}>
                {s.paceFinish ? `ready ${month(s.paceFinish)}` : s.pace.cents <= 0 ? "not growing" : "not in this lifetime"}
              </span>
            </Row>
          )}
          {s.remainingCents > 0 && g.monthlyCents && (
            <Row label="Your plan">
              <Money cents={g.monthlyCents} currency={currency} /> a month
              <span className={finishTone(s.planFinish)}>{s.planFinish ? `ready ${month(s.planFinish)}` : "—"}</span>
            </Row>
          )}
          {g.category?.unbudgeted && (
            <p className="text-xs text-muted-foreground">Budget an amount for {g.category.label} each month to build it up.</p>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

function DoneList({ goals, currency, onDelete }: { goals: GoalView[]; currency: string; onDelete: (g: GoalView) => void }) {
  const [pending, startTransition] = useTransition();
  function restore(g: GoalView) {
    startTransition(async () => {
      const res = await callAction(() => archiveGoalAction({ id: g.id, archived: false }));
      if (res.ok) toast.success(`${g.name} is back.`);
      else toast.error(res.error);
    });
  }
  return (
    <Collapsible className="mt-8">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground">
          <Archive /> Done ({goals.length})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className={cn("mt-2 divide-y divide-hairline rounded-xl border border-hairline", pending && "opacity-60")}>
          {goals.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm">
                {g.name}
                {g.scope === "personal" && <Lock className="ml-1.5 inline size-3 text-muted-foreground" aria-label="Just for you" />}
              </span>
              <span className="num text-xs text-muted-foreground">
                {formatCents(g.currentCents, { currency, hideCents: true })} of {formatCents(g.targetCents, { currency, hideCents: true })}
              </span>
              <span className="flex gap-1">
                <Button variant="ghost" size="sm" onClick={() => restore(g)} disabled={pending}>
                  <ArchiveRestore /> Bring back
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${g.name}`} onClick={() => onDelete(g)} disabled={pending}>
                  <Trash2 />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function DeleteGoal({ goal, onOpenChange }: { goal: GoalView; onOpenChange: (o: boolean) => void }) {
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {goal.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            The goal goes{goal.scope === "family" ? " for everyone in the household" : ""}. Its accounts, category and transactions stay as
            they are. This can&apos;t be undone; &ldquo;Mark done&rdquo; keeps it instead.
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
                const res = await callAction(() => deleteGoalAction({ id: goal.id }));
                if (res.ok) {
                  toast.success(`Deleted ${goal.name}.`);
                  onOpenChange(false);
                } else toast.error(res.error);
              });
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** `note`: accounts no goal can follow (`OtherCurrencyNote`). */
export function GoalsView({ data, scope, currency, note }: { data: GoalsPageData; scope: Scope; currency: string; note?: React.ReactNode }) {
  const [editing, setEditing] = useState<GoalView | "new" | null>(null);
  const [deleting, setDeleting] = useState<GoalView | null>(null);
  const active = data.goals.filter((g) => !g.archived);
  const done = data.goals.filter((g) => g.archived);
  const dated = active.filter((g) => g.summary.targetMonth);
  const onTrack = dated.filter((g) => g.summary.status === "on_track" || g.summary.status === "reached").length;
  const neededNow = sumCents(active.map((g) => g.summary.neededCents ?? 0));

  const newButton = (
    <Button size="sm" onClick={() => setEditing("new")}>
      <Plus /> New goal
    </Button>
  );

  return (
    <>
      <PageHeader title="Planning" description={`${SCOPE_LABELS[scope]} · goals & sinking funds`} actions={newButton} />
      <PlanningNav />
      {note}

      {active.length === 0 ? (
        <Empty className="rounded-xl border border-hairline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Target />
            </EmptyMedia>
            <EmptyTitle>{done.length ? "Every goal here is done" : "No goals yet"}</EmptyTitle>
            <EmptyDescription>
              Save toward something: an emergency fund, a trip, a car. Or set up a sinking fund that puts money aside each month for a bill
              that comes once a year, like insurance or property tax.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>{newButton}</EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Goals" hint={done.length ? `${done.length} done` : "in progress"}>
              <span className="num">{active.length}</span>
            </Stat>
            <Stat label="Still to go" hint="across these goals">
              <Money cents={sumCents(active.map((g) => g.summary.remainingCents))} currency={currency} hideCents />
            </Stat>
            <Stat label="Needed a month" hint="to be ready by their dates">
              <Money cents={neededNow} currency={currency} hideCents />
            </Stat>
            <Stat label="On track" hint={dated.length ? "of the goals with a date" : "add a date to a goal"}>
              <span className="num">
                {onTrack} of {dated.length}
              </span>
            </Stat>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {active.map((g) => (
              <GoalCard key={g.id} g={g} currency={currency} onEdit={() => setEditing(g)} onDelete={() => setDeleting(g)} />
            ))}
          </div>
        </>
      )}

      {done.length > 0 && <DoneList goals={done} currency={currency} onDelete={setDeleting} />}

      <p className="mt-8 max-w-3xl text-xs text-muted-foreground">
        A goal is ready by the start of its month: what&apos;s still to go is spread over this month up to then. Pace is how much the goal
        grew a month over the last three full months (fewer when it started later), and the ready month assumes it keeps that up. Account
        goals count the accounts&apos; balances (or only what they gained after a day you pick); a budget category counts what its rolling
        budget has built up, budgeted minus spent. Goals that follow the same account each count all of it.{" "}
        {active.some((g) => g.planned.length > 0) && "Bonuses you planned count in their months, in your view alone. "}
        Nothing here moves money.
      </p>

      {editing && (
        <GoalDialog
          key={editing === "new" ? "new" : editing.id}
          goal={editing === "new" ? null : editing}
          open
          onOpenChange={(o) => !o && setEditing(null)}
          accounts={data.accountChoices}
          categories={data.categoryChoices}
          defaultScope={scope === "personal" ? "personal" : "family"}
          today={data.today}
          currency={currency}
        />
      )}
      {deleting && <DeleteGoal goal={deleting} onOpenChange={(o) => !o && setDeleting(null)} />}
    </>
  );
}
