"use client";

import { Banknote, CircleCheck, Landmark, TriangleAlert, TrendingUp } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents, dayLabel } from "@/components/charts/chart-kit";
import { Sparkline } from "@/components/charts/sparkline";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AccountForecast, ForecastData, PaycheckAhead } from "@/lib/data/forecast";
import { FORECAST_HORIZONS, movedBetween, ONE_OFF_CENTS, type EverydayRate, type ForecastItem } from "@/lib/finance/forecast";
import { divideCents, formatCents, sumCents } from "@/lib/money";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { RecurringNav } from "./recurring-nav";

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** First day the projection ends below `line`. */
function firstBelow(a: AccountForecast, line: number) {
  return a.projection.days.find((d) => d.balanceCents < line) ?? null;
}

function StatusCell({ a }: { a: AccountForecast }) {
  const threshold = a.alertCents;
  if (a.status === "ok") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <CircleCheck className="size-3.5" aria-hidden /> Stays above {formatCents(threshold, { currency: a.currency, hideCents: true })}
      </span>
    );
  }
  const overdraft = a.status === "overdraft";
  const at = firstBelow(a, overdraft ? 0 : threshold);
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", overdraft ? "text-outflow" : "text-warning")}>
      <TriangleAlert className="size-3.5" aria-hidden />
      {overdraft ? "Overdrawn" : `Below ${formatCents(threshold, { currency: a.currency, hideCents: true })}`}
      {at && <span className="num font-normal text-muted-foreground">{dayLabel(at.date)}</span>}
    </span>
  );
}

function itemNote(i: ForecastItem): string[] {
  const notes: string[] = [];
  if (i.source === "detected") notes.push("detected");
  if (i.source === "paystub") notes.push("from your paystubs");
  if (i.source === "refund") notes.push(i.late ? "expected refund, late" : "expected refund");
  if (i.kind === "card") notes.push(i.basis === "owed" ? "balance owed" : "3-month average");
  else if (i.source === "history") notes.push("3-month average");
  if (i.assumedAccount) notes.push("account assumed");
  return notes;
}

/** The alert line is drawn when the balance comes near it (or crosses it), not miles below the chart. */
function alertLineShown(a: AccountForecast): boolean {
  return a.alertCents > 0 && (a.status !== "ok" || a.projection.lowCents < a.alertCents * 3);
}

/** The selected account's balance, day by day, with the alert line and the low point. */
function ForecastChart({ a, today }: { a: AccountForecast; today: string }) {
  const threshold = a.alertCents;
  const gid = useId().replace(/:/g, "");
  const p = a.projection;
  const byDate = useMemo(() => {
    const m = new Map<string, ForecastItem[]>();
    for (const i of p.items) m.set(i.date, [...(m.get(i.date) ?? []), i]);
    return m;
  }, [p.items]);
  const points = p.days.map((d) => ({ ...d, items: byDate.get(d.date) ?? [] }));
  return (
    <div className="h-56 w-full sm:h-64" role="img" aria-label={`Projected balance of ${a.name}, next ${p.days.length - 1} days`}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 240 }}>
        <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`fv-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--networth)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--networth)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={GRID_STROKE} />
          <XAxis dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={40} tickFormatter={(d: string) => (d === today ? "Today" : dayLabel(d))} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickCount={5} domain={["auto", "auto"]} tickFormatter={(v: number) => axisCents(v, a.currency)} />
          {alertLineShown(a) && (
            <ReferenceLine y={threshold} stroke="var(--warning)" strokeDasharray="4 4" strokeOpacity={0.8} ifOverflow="extendDomain" />
          )}
          {p.lowCents < 0 && <ReferenceLine y={0} stroke="var(--outflow)" strokeOpacity={0.6} ifOverflow="extendDomain" />}
          <Tooltip
            cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const pt = payload?.[0]?.payload as (typeof points)[number] | undefined;
              if (!active || !pt) return null;
              return (
                <TooltipCard title={pt.date === today ? "Today" : dayLabel(pt.date, true)}>
                  <TooltipRow color="var(--networth)" shape="line" label="Projected balance" value={formatCents(pt.balanceCents, { currency: a.currency })} strong />
                  {pt.items.slice(0, 6).map((i, k) => (
                    <TooltipRow key={k} label={i.label} value={formatCents(i.amountCents, { currency: a.currency })} />
                  ))}
                  {pt.items.length > 6 && <div className="text-muted-foreground">+{pt.items.length - 6} more</div>}
                </TooltipCard>
              );
            }}
          />
          <Area
            type="stepAfter"
            dataKey="balanceCents"
            stroke="var(--networth)"
            strokeWidth={2}
            fill={`url(#fv-${gid})`}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
            isAnimationActive={false}
          />
          <ReferenceDot
            x={p.lowDate}
            y={p.lowCents}
            r={4}
            fill={p.lowCents < 0 ? "var(--outflow)" : p.lowCents < threshold ? "var(--warning)" : "var(--networth)"}
            stroke="var(--card)"
            strokeWidth={2}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** One "Daily" line for a spread-out rate (everyday spending, usual deposits). */
function RateRow({ label, rate, horizonCents, currency, leftOutNote }: { label: string; rate: EverydayRate; horizonCents: number; currency: string; leftOutNote: string }) {
  const perDay = rate.totalCents ? divideCents(rate.totalCents, rate.days) : 0;
  return (
    <li className="flex items-center gap-3 py-2 text-sm">
      <span className="w-14 shrink-0 text-xs text-muted-foreground">Daily</span>
      <span className="min-w-0 flex-1">
        {label}
        <span className="block text-xs text-muted-foreground">
          about <span className="num">{formatCents(Math.abs(perDay), { currency })}</span> a day, from the last {rate.days} days
          {rate.leftOut > 0 && <> ({leftOutNote})</>}
        </span>
      </span>
      <Money cents={horizonCents} currency={currency} tone="flow" className="text-sm" />
      <span className="hidden w-24 shrink-0 sm:block" />
    </li>
  );
}

function ItemList({ a, today, rates }: { a: AccountForecast; today: string; rates: { everyday: boolean; deposits: boolean } }) {
  const p = a.projection;
  const balanceOn = new Map(p.days.map((d) => [d.date, d.balanceCents]));
  const lastOfDay = new Set<number>();
  p.items.forEach((i, k) => {
    if (p.items[k + 1]?.date !== i.date) lastOfDay.add(k);
  });
  return (
    <ul className="divide-y divide-hairline">
      {rates.deposits && a.deposits && (
        <RateRow label="Usual deposits" rate={a.deposits} horizonCents={p.depositsCents} currency={a.currency} leftOutNote="the largest, a one-off, left out" />
      )}
      {rates.everyday && a.everyday && (
        <RateRow
          label="Everyday spending"
          rate={a.everyday}
          horizonCents={p.everydayCents}
          currency={a.currency}
          leftOutNote={`${a.everyday.leftOut} one-off${a.everyday.leftOut === 1 ? "" : "s"} left out`}
        />
      )}
      {p.items.length === 0 && (
        <li className="py-3 text-sm text-muted-foreground">Nothing scheduled for this account in the next {p.days.length - 1} days.</li>
      )}
      {p.items.map((i, k) => {
        const notes = itemNote(i);
        return (
          <li key={`${i.date}-${i.label}-${k}`} className="flex items-center gap-3 py-2 text-sm">
            <span className={cn("num w-14 shrink-0 text-xs text-muted-foreground", i.late && "text-outflow")}>
              {i.late ? "Late" : i.date === today ? "Today" : dayLabel(i.date)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{i.label}</span>
              {notes.length > 0 && <span className="block text-xs text-muted-foreground">{notes.join(" · ")}</span>}
            </span>
            <Money cents={i.amountCents} currency={a.currency} tone="flow" className="text-sm" />
            <span className="hidden w-24 shrink-0 text-right text-xs sm:block">
              {lastOfDay.has(k) && <Money cents={balanceOn.get(i.date) ?? 0} currency={a.currency} tone="balance" className="text-muted-foreground" />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const PAY_CHANGES: Record<NonNullable<PaycheckAhead["change"]>["why"], string> = {
  deferral_starts: "401(k) contributions start over with the new year",
  deferral_limit: "your 401(k) reaches the year's limit",
  ss_starts: "Social Security starts over with the new year",
  ss_limit: "Social Security reaches the year's limit",
  usual: "than the check before it",
};

/** Where a planned check's amount comes from, and what makes it different from the one before. */
function payNote(c: PaycheckAhead): string {
  if (c.basis === "stub") return c.reimbursement ? "Reimbursement, from your paystub" : "From your paystub; the deposit isn't here yet";
  return c.like ? `Based on your ${dayLabel(c.like)} check` : "";
}

/** The viewer's next paychecks, worked out from their own paystubs. */
function PaychecksCard({ pay, today, currency }: { pay: PaycheckAhead[]; today: string; currency: string }) {
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Banknote className="size-4 text-muted-foreground" aria-hidden /> Paychecks ahead
        </CardTitle>
        <CardDescription>
          Worked out from{" "}
          <Link href="/taxes/paystubs" className="underline underline-offset-4">
            your paystubs
          </Link>
          ; only you see this. Raises, bonuses and overtime aren&apos;t guessed.
        </CardDescription>
      </CardHeader>
      <ul className="divide-y divide-hairline border-t border-hairline px-4 sm:px-6">
        {pay.map((c, k) => (
          <li key={`${c.date}-${k}`} className="flex items-start gap-3 py-2.5 text-sm">
            <span className={cn("num w-14 shrink-0 pt-0.5 text-xs text-muted-foreground", c.late && "text-outflow")}>
              {c.late ? "Late" : c.date === today ? "Today" : dayLabel(c.date)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate">{c.employer}</span>
                <Money cents={c.netCents} currency={currency} tone="flow" className="shrink-0 text-sm" />
              </div>
              {(c.parts.length > 1 || !c.parts[0]?.account) &&
                c.parts.map((p, j) => (
                  <div key={j} className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                    <span className="truncate">{p.account ?? (p.last4 ? `Account ending ${p.last4}, not here` : "Account unknown")}</span>
                    <span className="num shrink-0">{formatCents(p.cents, { currency })}</span>
                  </div>
                ))}
              <div className="text-xs text-muted-foreground">{payNote(c)}</div>
              {c.change && (
                <div className="text-xs text-warning">
                  <span className="num">{formatCents(Math.abs(c.change.cents), { currency })}</span> {c.change.cents < 0 ? "less" : "more"}
                  {c.change.why === "usual" ? " " : ": "}
                  {PAY_CHANGES[c.change.why]}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ForecastView({
  data,
  scope,
  currency,
  initialAccountId,
  note,
  alerts,
}: {
  data: ForecastData;
  scope: Scope;
  currency: string;
  initialAccountId: string | null;
  /** What the tiles leave out (`OtherCurrencyNote`). */
  note?: React.ReactNode;
  alerts: { on: boolean; days: number };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [selectedId, setSelectedId] = useState(initialAccountId);
  const selected = data.accounts.find((a) => a.id === selectedId) ?? data.accounts[0] ?? null;
  const threshold = data.thresholdCents;
  const days = data.horizonDays;

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(params.toString());
    if (value === null) next.delete(key);
    else next.set(key, value);
    startTransition(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
  }

  function select(id: string) {
    setSelectedId(id);
    const next = new URLSearchParams(params.toString());
    next.set("account", id);
    window.history.replaceState(null, "", `${pathname}?${next.toString()}`);
  }

  // Tiles add up accounts in the household currency only.
  const base = data.accounts.filter((a) => a.currency === currency);
  const total = (f: (a: AccountForecast) => number) => sumCents(base.map(f));
  const moved = movedBetween(base.flatMap((a) => a.projection.items));
  const lowest = [...base].sort((a, b) => a.projection.lowCents - b.projection.lowCents)[0];

  return (
    <>
      <PageHeader
        title="Recurring"
        description={`${SCOPE_LABELS[scope]} · next ${days} days · checking, savings & cash`}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {pending && <Spinner className="size-3.5 text-muted-foreground" />}
            {(data.refundsAvailable > 0 || data.refunds) && (
              <div className="flex items-center gap-2">
                <Switch id="refunds" checked={data.refunds} onCheckedChange={(v) => setParam("refunds", v ? "1" : null)} />
                <Label htmlFor="refunds" className="text-sm font-normal">
                  Expected refunds
                </Label>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Switch id="deposits" checked={data.deposits} onCheckedChange={(v) => setParam("deposits", v ? null : "0")} />
              <Label htmlFor="deposits" className="text-sm font-normal">
                Usual deposits
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="everyday" checked={data.everyday} onCheckedChange={(v) => setParam("everyday", v ? null : "0")} />
              <Label htmlFor="everyday" className="text-sm font-normal">
                Everyday spending
              </Label>
            </div>
            <ToggleGroup
              type="single"
              size="sm"
              value={String(days)}
              onValueChange={(v) => v && v !== String(days) && setParam("days", v)}
              aria-label="Forecast length"
            >
              {FORECAST_HORIZONS.map((h) => (
                <ToggleGroupItem key={h} value={String(h)} className="px-2.5 text-xs" aria-label={`Next ${h} days`}>
                  {h}d
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        }
      />
      <RecurringNav />
      {note}

      {data.accounts.length === 0 ? (
        <Empty className="rounded-xl border border-hairline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Landmark />
            </EmptyMedia>
            <EmptyTitle>No checking, savings or cash accounts here</EmptyTitle>
            <EmptyDescription>The forecast follows the balances of checking, savings and cash accounts in this view.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Cash now" hint={`${base.length} account${base.length === 1 ? "" : "s"}`}>
              <Money cents={total((a) => a.projection.startCents)} currency={currency} hideCents tone="balance" />
            </Stat>
            <Stat label="Expected in" hint={`${data.deposits ? "Income, usual deposits" : "Income"}${moved ? "; not moves between these accounts" : ", transfers"}`}>
              <Money cents={total((a) => a.projection.inCents + a.projection.depositsCents) - moved} currency={currency} hideCents />
            </Stat>
            <Stat label="Going out" hint={`Bills, card payments${data.everyday ? ", everyday" : ""}${moved ? "; not moves between these accounts" : ", transfers"}`}>
              <Money cents={-total((a) => a.projection.outCents + a.projection.everydayCents) - moved} currency={currency} hideCents />
            </Stat>
            <Stat
              label="Lowest point"
              hint={lowest ? <>{lowest.name} · <span className="num">{dayLabel(lowest.projection.lowDate)}</span></> : undefined}
            >
              {lowest ? <Money cents={lowest.projection.lowCents} currency={currency} hideCents tone="balance" /> : "—"}
            </Stat>
          </div>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="grid min-w-0 content-start gap-4">
              <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Account</TableHead>
                      <TableHead className="hidden text-right @2xl:table-cell">Today</TableHead>
                      <TableHead className="text-right">Lowest</TableHead>
                      <TableHead className="hidden text-right @lg:table-cell">In {days} days</TableHead>
                      <TableHead className="hidden @2xl:table-cell">
                        <span className="sr-only">Trend</span>
                      </TableHead>
                      <TableHead className="hidden @md:table-cell">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.accounts.map((a) => {
                      const on = a.id === selected?.id;
                      return (
                        <TableRow key={a.id} data-state={on ? "selected" : undefined} className="cursor-pointer" onClick={() => select(a.id)}>
                          <TableCell className="max-w-0 min-w-32">
                            <button type="button" aria-pressed={on} className="block w-full truncate rounded-sm text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60" onClick={(e) => (e.stopPropagation(), select(a.id))}>
                              {a.name}
                            </button>
                            <span className="block text-xs text-muted-foreground @md:hidden">
                              <StatusCell a={a} />
                            </span>
                          </TableCell>
                          <TableCell className="hidden text-right @2xl:table-cell">
                            <Money cents={a.projection.startCents} currency={a.currency} tone="balance" />
                          </TableCell>
                          <TableCell className="text-right">
                            <Money cents={a.projection.lowCents} currency={a.currency} tone="balance" />
                            <span className="num block text-xs text-muted-foreground">{a.projection.lowDate === data.today ? "Today" : dayLabel(a.projection.lowDate)}</span>
                          </TableCell>
                          <TableCell className="hidden text-right @lg:table-cell">
                            <Money cents={a.projection.endCents} currency={a.currency} tone="balance" />
                          </TableCell>
                          <TableCell className="hidden text-muted-foreground @2xl:table-cell">
                            <Sparkline points={a.projection.days.map((d) => d.balanceCents)} label={`${a.name} trend`} />
                          </TableCell>
                          <TableCell className="hidden @md:table-cell">
                            <StatusCell a={a} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {selected && (
                <Card className="gap-4">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <TrendingUp className="size-4 text-muted-foreground" aria-hidden /> {selected.name}
                    </CardTitle>
                    <CardDescription>
                      Projected end-of-day balance, next {days} days
                      {!data.everyday && !data.deposits
                        ? " · everyday spending and usual deposits left out"
                        : !data.everyday
                          ? " · everyday spending left out"
                          : !data.deposits && " · usual deposits left out"}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-3">
                    <ForecastChart a={selected} today={data.today} />
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      <LegendItem color="var(--networth)" shape="line" label="Projected balance" />
                      {alertLineShown(selected) && <LegendItem color="var(--warning)" shape="line" label={`Your alert line, ${formatCents(selected.alertCents, { currency: selected.currency, hideCents: true })}`} />}
                      {selected.projection.lowCents < 0 && <LegendItem color="var(--outflow)" shape="line" label="Zero" />}
                    </div>
                  </CardContent>
                </Card>
              )}

              {data.pay.length > 0 && <PaychecksCard pay={data.pay} today={data.today} currency={currency} />}
            </div>

            {selected && (
              <Card className="content-start gap-0 pb-0">
                <CardHeader className="pb-3">
                  <CardTitle>What moves it</CardTitle>
                  <CardDescription>
                    {selected.name} · <Money cents={selected.projection.inCents + selected.projection.depositsCents} currency={selected.currency} hideCents /> in,{" "}
                    <Money cents={-(selected.projection.outCents + selected.projection.everydayCents)} currency={selected.currency} hideCents /> out
                  </CardDescription>
                </CardHeader>
                <div className="border-t border-hairline px-4 sm:px-6 xl:max-h-[40rem] xl:overflow-y-auto">
                  <ItemList a={selected} today={data.today} rates={{ everyday: data.everyday, deposits: data.deposits }} />
                </div>
              </Card>
            )}
          </div>

          <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted-foreground">
            Each account starts from its current balance. Tracked bills and income land on their due dates (one up to a week late counts
            today); repeating payments and deposits found in your history that you don&apos;t track are marked <em>detected</em>. Pay is planned from your paystubs when you keep them here: a check
            like your last usual one, changing when the year&apos;s 401(k) limit is reached and when it starts over. A card is
            paid on its usual day: the balance owed when that&apos;s in line with what you usually pay, otherwise your 3-month average, so bills
            charged to a card reach checking only through that payment. Everyday spending is the average of the last 90 days&apos; other
            outflows, leaving out one-offs of {formatCents(ONE_OFF_CENTS, { currency, hideCents: true })} or more. Usual deposits are the
            same for money that comes in at no set time or amount (side income, reimbursements, pay too uneven to detect), leaving out the
            largest when it alone is over 40% of them. Expected refunds count only when you switch them on (a store may never send one), on
            the day they&apos;re due, and never once a deposit that may be them is here.{" "}
            {alerts.on ? (
              <>
                You&apos;re warned when an account is forecast to drop below{" "}
                {formatCents(threshold, { currency, hideCents: true })} within {alerts.days} days; warnings leave usual deposits out, since
                they may come late, so they err early
              </>
            ) : (
              <>Low-balance warnings are off</>
            )}{" "}
            (
            <Link href="/settings/notifications" className="underline underline-offset-4">
              Notifications
            </Link>
            ).
          </p>
        </>
      )}
    </>
  );
}
