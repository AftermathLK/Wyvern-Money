"use client";

import { ArrowRight, CalendarSync, ChevronDown, Copy, Download, RefreshCcw, Repeat, Sparkles, Wand2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  autofillBudgetAction,
  copyPreviousTargetsAction,
  setBudgetTargetAction,
  setCategoryBudgetModeAction,
} from "@/lib/actions/budget";
import { callAction } from "@/lib/call-action";
import type { BudgetGroup, BudgetMonthData, BudgetRow } from "@/lib/data/budget";
import type { BudgetMode, CategoryGroupKind } from "@/lib/db/schema";
import { rowPaceStatus, type PaceStatus } from "@/lib/finance/budget";
import { formatCents, sumCents } from "@/lib/money";
import { readAgain } from "@/lib/read-again";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { BudgetNav } from "./budget-nav";
import { BudgetTargetInput } from "./budget-target-input";
import { SafeToSpendMeter } from "./safe-to-spend-meter";

const KIND_LABEL: Record<CategoryGroupKind, string> = {
  income: "Income",
  fixed: "Fixed bills",
  variable: "Everyday spending",
  savings: "Savings & sinking funds",
};

const PACE_BAR: Record<PaceStatus, string> = {
  none: "bg-muted-foreground/40",
  under: "bg-networth",
  on_track: "bg-networth",
  ahead: "bg-warning",
  over: "bg-outflow",
};

const PACE_TEXT: Partial<Record<PaceStatus, { label: string; className: string }>> = {
  ahead: { label: "Ahead of pace", className: "text-warning" },
  over: { label: "Over", className: "text-outflow" },
};

type Overrides = Record<string, { budgeted?: number; mode?: BudgetMode }>;

/** Category (+ progress) · Target · Spent · Available; narrow containers keep Category · Target. */
const GRID = "grid grid-cols-[minmax(0,1fr)_7.5rem] items-center gap-x-4 px-4 @2xl:grid-cols-[minmax(0,1fr)_8rem_7rem_7rem]";

/** Re-derive a row after an optimistic edit (same formulas as the server). */
function applyOverride(row: BudgetRow, o: Overrides[string] | undefined, paceBps: number): BudgetRow {
  if (!o) return row;
  const budgeted = o.budgeted ?? row.budgeted;
  const mode = o.mode ?? row.mode;
  const carry = mode === "rollover_envelope" && row.kind !== "income" ? row.carryIn : 0;
  const available = row.kind === "income" ? budgeted - row.used : carry + budgeted - row.used;
  return {
    ...row,
    budgeted,
    mode,
    available,
    pace: rowPaceStatus(row.kind, row.used, carry + budgeted, paceBps),
  };
}

function ProgressBar({ row, paceBps, showPace }: { row: BudgetRow; paceBps: number; showPace: boolean }) {
  const carry = row.mode === "rollover_envelope" && row.kind !== "income" ? row.carryIn : 0;
  const allowance = row.kind === "income" ? row.budgeted : carry + row.budgeted;
  const pct = allowance > 0 ? Math.min(100, (row.used / allowance) * 100) : row.used > 0 ? 100 : 0;
  const color = row.kind === "income" ? "bg-inflow" : PACE_BAR[row.pace];
  return (
    <div className="relative h-1.5 w-full rounded-full bg-muted" aria-hidden>
      <div className={cn("h-full rounded-full", color)} style={{ width: `${Math.max(0, pct)}%` }} />
      {showPace && row.kind === "variable" && allowance > 0 && paceBps > 0 && paceBps < 10000 && (
        <div className="absolute -top-[3px] h-3 w-0.5 rounded-full bg-foreground/60" style={{ left: `calc(${paceBps / 100}% - 1px)` }} />
      )}
    </div>
  );
}

function ModeMenu({ row, onChange, disabled }: { row: BudgetRow; onChange: (m: BudgetMode) => void; disabled: boolean }) {
  if (row.kind === "income") return null;
  const rollover = row.mode === "rollover_envelope";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          className={cn(
            "inline-flex h-5 items-center gap-0.5 rounded-full border px-1.5 text-[10px] font-medium uppercase tracking-wide transition-colors",
            rollover ? "border-networth/30 bg-networth-muted text-networth" : "border-hairline text-muted-foreground hover:text-foreground",
          )}
          aria-label={`Budget mode for ${row.name}: ${rollover ? "rollover envelope" : "monthly reset"}`}
        >
          {rollover ? <Repeat className="size-2.5" /> : <RefreshCcw className="size-2.5" />}
          {rollover ? "Rollover" : "Monthly"}
          <ChevronDown className="size-2.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Budget mode</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={row.mode} onValueChange={(v) => onChange(v as BudgetMode)}>
          <DropdownMenuRadioItem value="monthly_reset" className="items-start">
            <div>
              <div>Monthly reset</div>
              <div className="text-xs text-muted-foreground">Starts fresh every month.</div>
            </div>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="rollover_envelope" className="items-start">
            <div>
              <div>Rollover envelope</div>
              <div className="text-xs text-muted-foreground">Unused money and overspending carry into next month.</div>
            </div>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Row({
  row,
  currency,
  paceBps,
  showPace,
  busy,
  onTarget,
  onMode,
}: {
  row: BudgetRow;
  currency: string;
  paceBps: number;
  showPace: boolean;
  busy: boolean;
  onTarget: (row: BudgetRow, amount: string, cents: number) => void;
  onMode: (row: BudgetRow, mode: BudgetMode) => void;
}) {
  const income = row.kind === "income";
  const paceText = PACE_TEXT[row.pace];
  const carry = row.mode === "rollover_envelope" && !income ? row.carryIn : 0;
  const paid = row.kind === "fixed" && row.budgeted > 0 && row.used >= row.budgeted && row.pace !== "over";
  return (
    <div className={cn(GRID, "py-2.5")}>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium" title={row.name}>
            {row.name}
          </span>
          <ModeMenu row={row} onChange={(m) => onMode(row, m)} disabled={busy} />
          {busy && <Spinner className="size-3" />}
        </div>
        <ProgressBar row={row} paceBps={paceBps} showPace={showPace} />
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">
            {paceText ? (
              <span className={cn("font-medium", paceText.className)}>{paceText.label}</span>
            ) : paid ? (
              <span className="font-medium text-inflow">Paid</span>
            ) : carry !== 0 ? (
              <span className={cn(carry < 0 && "text-outflow")}>
                {carry > 0 ? "+" : "−"}
                <span className="num">{formatCents(Math.abs(carry), { currency, hideCents: true })}</span>{" "}
                {carry > 0 ? "rolled over" : "overspent before"}
              </span>
            ) : null}
          </span>
          <span className="num shrink-0 @2xl:hidden">
            {formatCents(row.used, { currency, hideCents: true })} {income ? "in" : "spent"} ·{" "}
            {formatCents(row.available, { currency, hideCents: true })} {income ? "to go" : "left"}
          </span>
        </div>
      </div>

      <div className="self-start">
        <BudgetTargetInput
          cents={row.budgeted}
          currency={currency}
          label={`${income ? "Expected" : "Target"} for ${row.name}`}
          onCommit={(amount, cents) => onTarget(row, amount, cents)}
        />
        {row.avg3 > 0 && row.avg3 !== row.budgeted && (
          <button
            type="button"
            className="num block w-full px-2 text-right text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => onTarget(row, String(row.avg3 / 100), row.avg3)}
            title="Use the 3-month average"
          >
            avg {formatCents(row.avg3, { currency, hideCents: true })}
          </button>
        )}
      </div>

      <div className="hidden self-start pt-1.5 text-right text-sm @2xl:block">
        <Money cents={row.used} currency={currency} className={cn(row.used === 0 && "text-muted-foreground")} />
      </div>

      <div className="hidden self-start pt-1.5 text-right text-sm @2xl:block">
        <Money
          cents={row.available}
          currency={currency}
          className={cn("font-medium", row.available < 0 && !income && "text-outflow", income && row.used > 0 && row.available <= 0 && "text-inflow")}
        />
      </div>
    </div>
  );
}

function GroupSection({
  group,
  rows,
  currency,
  paceBps,
  showPace,
  busy,
  onTarget,
  onMode,
}: {
  group: BudgetGroup;
  rows: BudgetRow[];
  currency: string;
  paceBps: number;
  showPace: boolean;
  busy: Set<string>;
  onTarget: (row: BudgetRow, amount: string, cents: number) => void;
  onMode: (row: BudgetRow, mode: BudgetMode) => void;
}) {
  const budgeted = sumCents(rows.map((r) => r.budgeted));
  const used = sumCents(rows.map((r) => r.used));
  const available = sumCents(rows.map((r) => r.available));
  return (
    <section className="border-b border-hairline last:border-b-0">
      <div className={cn(GRID, "bg-muted/40 py-2")}>
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm font-semibold">{group.name}</h3>
          {group.name.toLowerCase() !== KIND_LABEL[group.kind].toLowerCase() && (
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">{KIND_LABEL[group.kind]}</span>
          )}
          {group.scope === "personal" && (
            <span className="rounded-full bg-networth-muted px-1.5 py-0.5 text-[10px] font-medium text-networth">Only you</span>
          )}
        </div>
        <div className="num px-2 text-right text-xs font-medium text-muted-foreground">{formatCents(budgeted, { currency, hideCents: true })}</div>
        <div className="num hidden text-right text-xs font-medium text-muted-foreground @2xl:block">
          {formatCents(used, { currency, hideCents: true })}
        </div>
        <div className="num hidden text-right text-xs font-medium text-muted-foreground @2xl:block">
          {formatCents(available, { currency, hideCents: true })}
        </div>
      </div>
      <div className="divide-y divide-hairline">
        {rows.map((r) => (
          <Row
            key={r.categoryId}
            row={r}
            currency={currency}
            paceBps={paceBps}
            showPace={showPace}
            busy={busy.has(r.categoryId)}
            onTarget={onTarget}
            onMode={onMode}
          />
        ))}
      </div>
    </section>
  );
}

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function BudgetView({
  data,
  currency,
  monthLabel,
  aside,
  note,
}: {
  data: BudgetMonthData;
  currency: string;
  monthLabel: string;
  aside?: React.ReactNode;
  /** What no total counts (`OtherCurrencyNote`). */
  note?: React.ReactNode;
}) {
  const router = useRouter();
  const [overrides, setOverrides] = useState<Overrides>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<null | "empty" | "all" | "copy">(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [, startTransition] = useTransition();

  const groups = useMemo(
    () =>
      data.groups.map((g) => ({
        group: g,
        rows: g.rows.map((r) => applyOverride(r, overrides[r.categoryId], data.paceBps)),
      })),
    [data, overrides],
  );
  const allRows = groups.flatMap((g) => g.rows);
  const incomeRows = allRows.filter((r) => r.kind === "income");
  const expenseRows = allRows.filter((r) => r.kind !== "income");
  const incomeBudgeted = sumCents(incomeRows.map((r) => r.budgeted));
  const expenseBudgeted = sumCents(expenseRows.map((r) => r.budgeted));
  const leftToBudget = incomeBudgeted - expenseBudgeted;

  function mark(id: string, on: boolean) {
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function clearOverride(id: string) {
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function onTarget(row: BudgetRow, amount: string, cents: number) {
    setOverrides((prev) => ({ ...prev, [row.categoryId]: { ...prev[row.categoryId], budgeted: cents } }));
    mark(row.categoryId, true);
    startTransition(async () => {
      const res = await callAction(() => setBudgetTargetAction({ categoryId: row.categoryId, month: data.month, amount }));
      if (!res.ok) toast.error(res.error);
      readAgain(router, res);
      clearOverride(row.categoryId);
      mark(row.categoryId, false);
    });
  }

  function onMode(row: BudgetRow, mode: BudgetMode) {
    if (mode === row.mode) return;
    setOverrides((prev) => ({ ...prev, [row.categoryId]: { ...prev[row.categoryId], mode } }));
    mark(row.categoryId, true);
    startTransition(async () => {
      const res = await callAction(() => setCategoryBudgetModeAction({ categoryId: row.categoryId, mode }));
      if (!res.ok) toast.error(res.error);
      else toast.success(`${row.name}: ${mode === "rollover_envelope" ? "rollover envelope" : "monthly reset"}`);
      readAgain(router, res);
      clearOverride(row.categoryId);
      mark(row.categoryId, false);
    });
  }

  function runBulk(kind: "empty" | "all" | "copy") {
    setBulk(kind);
    startTransition(async () => {
      const res = await callAction(() =>
        kind === "copy" ? copyPreviousTargetsAction({ month: data.month }) : autofillBudgetAction({ month: data.month, mode: kind }),
      );
      if (!res.ok) toast.error(res.error);
      else if (res.data.updated === 0) toast.info(kind === "copy" ? "Nothing to copy — every category already has a target." : "Targets already match the 3-month average.");
      else toast.success(`Updated ${res.data.updated} target${res.data.updated === 1 ? "" : "s"}`);
      readAgain(router, res);
      setBulk(null);
    });
  }

  const showPace = data.isCurrentMonth;
  const hasRows = allRows.length > 0;

  return (
    <>
      <PageHeader
        title="Budget"
        description={`${SCOPE_LABELS[data.scope]} · ${monthLabel}`}
        className="mb-4"
        actions={
          <span className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <a href="/api/budget/export?period=month" download>
              <Download /> CSV
            </a>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={!!bulk || !hasRows}>
                {bulk ? <Spinner /> : <Wand2 />} Auto-fill <ChevronDown className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onSelect={() => runBulk("empty")}>
                <Sparkles /> Fill empty targets from 3-month average
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setConfirmAll(true)}>
                <CalendarSync /> Set every target to its 3-month average…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => runBulk("copy")}>
                <Copy /> Copy last month&apos;s targets into empty ones
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </span>
        }
      />
      <BudgetNav />
      {note}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Expected income" hint={<>Received <span className="num">{formatCents(data.totals.incomeReceived, { currency, hideCents: true })}</span></>}>
          <Money cents={incomeBudgeted} currency={currency} hideCents />
        </Stat>
        <Stat label="Budgeted">
          <Money cents={expenseBudgeted} currency={currency} hideCents />
        </Stat>
        <Stat label="Spent & saved" hint={showPace ? <>Month <span className="num">{Math.round(data.paceBps / 100)}%</span> elapsed</> : undefined}>
          <Money cents={data.totals.expenseSpent} currency={currency} hideCents />
        </Stat>
        <Stat label={leftToBudget < 0 ? "Over-budgeted" : "Left to budget"} hint={leftToBudget < 0 ? "Targets exceed expected income" : undefined}>
          <Money cents={Math.abs(leftToBudget)} currency={currency} hideCents className={cn(leftToBudget < 0 && "text-warning")} />
        </Stat>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          {!hasRows ? (
            <Empty className="border border-dashed border-hairline">
              <EmptyHeader>
                <EmptyTitle>No categories in this scope</EmptyTitle>
                <EmptyDescription>
                  {data.scope === "personal"
                    ? "Personal budget categories (like an allowance) appear here once you have some."
                    : "Categories appear here once the household has some."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Card className="@container gap-0 overflow-hidden py-0">
              <div className={cn(GRID, "hidden border-b border-hairline py-2 text-xs font-medium text-muted-foreground @2xl:grid")}>
                <span>Category{showPace && " · progress vs. today"}</span>
                <span className="px-2 text-right">Target</span>
                <span className="text-right">Spent</span>
                <span className="text-right">Available</span>
              </div>
              {groups.map(({ group, rows }) => (
                <GroupSection
                  key={group.id}
                  group={group}
                  rows={rows}
                  currency={currency}
                  paceBps={data.paceBps}
                  showPace={showPace}
                  busy={busy}
                  onTarget={onTarget}
                  onMode={onMode}
                />
              ))}
            </Card>
          )}

          {(data.unbudgeted.uncategorizedOutflow > 0 || data.unbudgeted.outOfScopeOutflow > 0) && (
            <div className="mt-4 grid gap-2 rounded-xl border border-dashed border-hairline px-4 py-3 text-sm">
              <div className="text-xs font-medium text-muted-foreground">Spending outside this budget (counts against Safe-to-Spend)</div>
              {data.unbudgeted.uncategorizedOutflow > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <Link href="/transactions?filter=uncategorized" className="inline-flex items-center gap-1 hover:underline">
                    Uncategorized <ArrowRight className="size-3" />
                  </Link>
                  <Money cents={data.unbudgeted.uncategorizedOutflow} currency={currency} />
                </div>
              )}
              {data.unbudgeted.outOfScopeOutflow > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">
                    {data.scope === "family" ? "Personal categories" : "Other members' personal categories"}
                  </span>
                  <Money cents={data.unbudgeted.outOfScopeOutflow} currency={currency} />
                </div>
              )}
            </div>
          )}
        </div>

        <aside className="grid content-start gap-4">
          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Safe to spend</CardTitle>
              <CardDescription>Income − fixed bills − savings goals − everyday spent</CardDescription>
            </CardHeader>
            <CardContent>
              <SafeToSpendMeter data={data.safeToSpend} paceBps={showPace ? data.paceBps : null} currency={currency} />
            </CardContent>
          </Card>
          {aside}
        </aside>
      </div>

      <AlertDialog open={confirmAll} onOpenChange={setConfirmAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace every target with its 3-month average?</AlertDialogTitle>
            <AlertDialogDescription>
              Every category shown for {monthLabel} gets the average of what it spent (or received) over the previous three months
              (fewer while your history is shorter), rounded to whole amounts. Categories without history keep their current target.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => runBulk("all")}>Replace targets</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
