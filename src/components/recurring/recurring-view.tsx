"use client";

import { Check, MoreHorizontal, Pause, Pencil, Play, Plus, Radar, Repeat, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { dayLabel } from "@/lib/dates";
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
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  acceptSuggestionAction,
  deleteRecurringAction,
  dismissSuggestionAction,
  setRecurringActiveAction,
} from "@/lib/actions/recurring";
import type { ActionResult } from "@/lib/actions/result";
import { callAction } from "@/lib/call-action";
import type { ForecastData } from "@/lib/data/forecast";
import type { RecurringPageData, SeriesView, SuggestionView } from "@/lib/data/recurring";
import { diffDays, formatMonthLabel } from "@/lib/dates";
import { FREQUENCY_LABEL } from "@/lib/finance/recurring";
import { formatCents } from "@/lib/money";
import { readAgain } from "@/lib/read-again";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { BillCalendar } from "./bill-calendar";
import { ForecastSummaryCard } from "./forecast-summary-card";
import { RecurringDialog } from "./recurring-dialog";
import { RecurringNav } from "./recurring-nav";

function relativeDue(date: string, today: string): string {
  const d = diffDays(date, today);
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  if (d > 1 && d < 14) return `In ${d} days`;
  if (d < 0) return `${-d} day${d === -1 ? "" : "s"} ago`;
  return dayLabel(date);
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

function SeriesRow({
  s,
  today,
  currency,
  categoryLabel,
  busy,
  onEdit,
  onToggle,
  onDelete,
}: {
  s: SeriesView;
  today: string;
  currency: string;
  categoryLabel: string | null;
  busy: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const late = s.isActive && s.nextDueDate < today;
  return (
    <li className={cn("grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-4 py-2.5 @2xl:grid-cols-[minmax(0,1.6fr)_7rem_7rem_minmax(0,1fr)_auto]", !s.isActive && "opacity-60")}>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium" title={s.name}>
            {s.name}
          </span>
          {busy && <Spinner className="size-3" />}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {s.isSubscription && <span className="shrink-0 rounded-full bg-networth-muted px-1.5 text-[10px] font-medium text-networth">Sub</span>}
          {s.scope === "personal" && <span className="shrink-0 rounded-full border border-hairline px-1.5 text-[10px]">Only you</span>}
          {!s.isActive && <span className="shrink-0 rounded-full border border-hairline px-1.5 text-[10px]">Paused</span>}
          <span className="truncate">
            {FREQUENCY_LABEL[s.frequency]}
            {categoryLabel && ` · ${categoryLabel}`}
            <span className={cn("@2xl:hidden", late && "text-outflow")}>{s.isActive && ` · ${relativeDue(s.nextDueDate, today).replace(/^(Today|Tomorrow|In )/, (w) => w.toLowerCase())}`}</span>
            <span className="@2xl:hidden">{s.accountName && ` · ${s.accountName}`}</span>
          </span>
        </div>
      </div>
      <div className="hidden text-sm @2xl:block">
        <div className={cn(late && "text-outflow")}>{s.isActive ? relativeDue(s.nextDueDate, today) : "—"}</div>
        {s.lastPaidDate && <div className="text-xs text-muted-foreground">Paid {dayLabel(s.lastPaidDate)}</div>}
      </div>
      <div className="text-right">
        <Money cents={s.amountCents} currency={currency} tone="flow" className="text-sm" />
        {s.frequency !== "monthly" && (
          <div className="num text-[11px] text-muted-foreground">{formatCents(s.monthlyCents, { currency, hideCents: true })}/mo</div>
        )}
      </div>
      <div className="hidden truncate text-sm text-muted-foreground @2xl:block" title={s.isAutoDetected ? "Detected automatically" : "Added manually"}>
        {s.accountName ?? "Any account"}
      </div>
      <div className="flex justify-end">
        {s.editable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${s.name}`} disabled={busy}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil /> Edit
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onToggle}>
                {s.isActive ? <Pause /> : <Play />} {s.isActive ? "Pause" : "Resume"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="w-8" />
        )}
      </div>
    </li>
  );
}

function SuggestionRow({
  p,
  currency,
  busy,
  onAccept,
  onDismiss,
}: {
  p: SuggestionView;
  currency: string;
  busy: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{p.payee}</span>
          {p.isSubscription && <span className="rounded-full bg-networth-muted px-1.5 py-0.5 text-[10px] font-medium text-networth">Sub</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {FREQUENCY_LABEL[p.frequency]} · {p.accountName} · <span className="num">{p.occurrences}</span> {p.amountCents > 0 ? "deposits" : "payments"} since {dayLabel(p.firstDate)} ·
          next ~{dayLabel(p.nextDueDate)}
        </div>
      </div>
      <div className="text-right">
        <Money cents={p.amountCents} currency={currency} tone="flow" className="text-sm" />
        <div className="text-[11px] text-muted-foreground">
          {p.variableAmount ? "varies" : "fixed"} · <span className="num">{p.confidence}%</span> sure
        </div>
      </div>
      <div className="flex gap-1">
        <Button size="sm" variant="outline" onClick={onAccept} disabled={busy}>
          {busy ? <Spinner /> : <Check />} Track
        </Button>
        <Button size="icon-sm" variant="ghost" onClick={onDismiss} disabled={busy} aria-label={`Dismiss ${p.payee}`} title="Not recurring">
          <X />
        </Button>
      </div>
    </li>
  );
}

export function RecurringView({
  data,
  forecast,
  currency,
  note,
}: {
  data: RecurringPageData;
  forecast: ForecastData;
  currency: string;
  /** What no total counts (`OtherCurrencyNote`). */
  note?: React.ReactNode;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<{ open: boolean; series: SeriesView | null }>({ open: false, series: null });
  const [toDelete, setToDelete] = useState<SeriesView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function run(key: string, fn: () => Promise<ActionResult<unknown>>, success?: string) {
    setBusy(key);
    startTransition(async () => {
      const res = await callAction(fn);
      if (!res.ok) toast.error(res.error ?? "Something went wrong.");
      else if (success) toast.success(success);
      readAgain(router, res);
      setBusy(null);
    });
  }

  const active = data.series.filter((s) => s.isActive);
  const paused = data.series.filter((s) => !s.isActive);
  const lowest = forecast.accounts.filter((a) => a.currency === currency).sort((a, b) => a.projection.lowCents - b.projection.lowCents)[0];

  return (
    <>
      <PageHeader
        title="Recurring"
        description={`${SCOPE_LABELS[data.scope]} · ${formatMonthLabel(data.month)} · ${data.summary.activeCount} tracked`}
        actions={
          <Button size="sm" onClick={() => setDialog({ open: true, series: null })}>
            <Plus /> Add recurring
          </Button>
        }
      />
      <RecurringNav />
      {note}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Bills per month" hint={data.summary.monthlyIncome > 0 ? <>Income <span className="num">{formatCents(data.summary.monthlyIncome, { currency, hideCents: true })}</span>/mo</> : undefined}>
          <Money cents={-data.summary.monthlyBills} currency={currency} hideCents />
        </Stat>
        <Stat
          label="Subscriptions"
          hint={
            <>
              <span className="num">{data.summary.subscriptionCount}</span> tracked ·{" "}
              <Link href="/recurring/subscriptions" className="underline-offset-2 hover:text-foreground hover:underline">
                See all
              </Link>
            </>
          }
        >
          <Money cents={-data.summary.subscriptionMonthly} currency={currency} hideCents />
          <span className="text-sm font-normal text-muted-foreground">/mo</span>
        </Stat>
        <Stat label="Due next 30 days">
          <Money cents={-data.forecast.totalOutflow} currency={currency} hideCents />
        </Stat>
        <Stat
          label="Lowest balance ahead"
          hint={lowest ? <>{lowest.name} · <span className="num">{dayLabel(lowest.projection.lowDate)}</span></> : "No cash accounts in scope"}
        >
          {lowest ? <Money cents={lowest.projection.lowCents} currency={currency} hideCents tone="balance" /> : "—"}
        </Stat>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid min-w-0 content-start gap-4">
          <BillCalendar month={data.month} today={data.today} entries={data.calendar} currency={currency} />

          {data.suggestions.length > 0 && (
            <Card className="gap-0 pb-0">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2">
                  <Radar className="size-4 text-muted-foreground" aria-hidden /> Detected patterns
                </CardTitle>
                <CardDescription>Repeating bills and deposits found in your history that aren&apos;t tracked yet</CardDescription>
              </CardHeader>
              <ul className="divide-y divide-hairline border-t border-hairline">
                {data.suggestions.map((p) => {
                  const direction = p.amountCents > 0 ? "in" : "out";
                  const key = `${p.accountId}|${p.merchantKey}|${direction}`;
                  return (
                    <SuggestionRow
                      key={key}
                      p={p}
                      currency={currency}
                      busy={busy === key}
                      onAccept={() => run(key, () => acceptSuggestionAction({ accountId: p.accountId, merchantKey: p.merchantKey, direction }), `Tracking ${p.payee}`)}
                      onDismiss={() => run(key, () => dismissSuggestionAction({ accountId: p.accountId, merchantKey: p.merchantKey, direction }))}
                    />
                  );
                })}
              </ul>
            </Card>
          )}

          <Card className="@container gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2">
                <Repeat className="size-4 text-muted-foreground" aria-hidden /> Tracked
              </CardTitle>
              <CardDescription>Bills, subscriptions and income you follow</CardDescription>
            </CardHeader>
            {data.series.length === 0 ? (
              <Empty className="border-t border-hairline">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Repeat />
                  </EmptyMedia>
                  <EmptyTitle>Nothing tracked yet</EmptyTitle>
                  <EmptyDescription>Track a detected pattern above, or add a bill manually.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className="divide-y divide-hairline border-t border-hairline">
                {[...active, ...paused].map((s) => (
                  <SeriesRow
                    key={s.id}
                    s={s}
                    today={data.today}
                    currency={s.otherCurrency ?? currency}
                    categoryLabel={s.categoryId ? (data.categoryLabels[s.categoryId] ?? null) : null}
                    busy={busy === s.id}
                    onEdit={() => setDialog({ open: true, series: s })}
                    onToggle={() =>
                      run(s.id, () => setRecurringActiveAction({ id: s.id, isActive: !s.isActive }), s.isActive ? `Paused ${s.name}` : `Resumed ${s.name}`)
                    }
                    onDelete={() => setToDelete(s)}
                  />
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="grid content-start gap-4">
          <ForecastSummaryCard data={forecast} />
        </aside>
      </div>

      <RecurringDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        series={dialog.series}
        accounts={data.accounts}
        categoryOptions={data.categoryOptions}
        categoryLabels={data.categoryLabels}
        today={data.today}
        defaultScope={data.scope === "personal" ? "personal" : "family"}
      />

      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {toDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It stops appearing in the calendar and forecast. Transactions aren&apos;t affected. If it was detected automatically it may be
              suggested again — pause it instead to keep it quiet.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const s = toDelete;
                setToDelete(null);
                if (s) run(s.id, () => deleteRecurringAction({ id: s.id }), `Deleted ${s.name}`);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
