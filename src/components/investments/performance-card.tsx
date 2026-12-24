"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useTransition } from "react";
import { Area, ComposedChart, CartesianGrid, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, TooltipCard, TooltipRow, axisCents, dayLabel, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { BenchmarkView, ChartPoint, PerformanceView } from "@/lib/data/performance";
import { diffDays } from "@/lib/dates";
import { BENCHMARK_IDS, BENCHMARKS, DEFAULT_BENCHMARK, benchmarkFunds, type BenchmarkId } from "@/lib/finance/benchmarks";
import { PERFORMANCE_PERIOD_LABELS, PERFORMANCE_PERIODS, type PerformancePeriod } from "@/lib/finance/performance";
import { formatBps, formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const VALUE_COLOR = "var(--networth)";
const INVESTED_COLOR = "var(--muted-foreground)";
const BENCHMARK_COLOR = "var(--cat-2)";

function SignedPct({ bps, className }: { bps: number | null; className?: string }) {
  if (bps === null) return <span className={cn("num text-muted-foreground", className)}>—</span>;
  return (
    <span className={cn("num", bps > 0 ? "text-inflow" : bps < 0 ? "text-outflow" : "text-muted-foreground", className)}>
      {formatBps(bps, { signDisplay: "exceptZero" })}
    </span>
  );
}

function Row({ label, hint, children, strong }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="min-w-0 text-sm text-muted-foreground">
        {label}
        {hint && <div className="text-xs">{hint}</div>}
      </dt>
      <dd className={cn("shrink-0 text-right text-sm", strong && "font-semibold")}>{children}</dd>
    </div>
  );
}

/** Writes one address parameter (null removes it), so the server works the figures out again. */
function useParam(): [boolean, (key: string, value: string | null) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  return [
    pending,
    (key, value) => {
      const next = new URLSearchParams(params.toString());
      if (value === null) next.delete(key);
      else next.set(key, value);
      startTransition(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
    },
  ];
}

/** The period picker writes `?period=`. */
function PeriodPicker({ period }: { period: PerformancePeriod }) {
  const [pending, set] = useParam();
  return (
    <div className="flex items-center gap-2">
      {pending && <Spinner className="size-3.5 text-muted-foreground" />}
      <ToggleGroup
        type="single"
        size="sm"
        value={period}
        onValueChange={(v) => {
          if (v && v !== period) set("period", v);
        }}
        aria-label="Performance period"
      >
        {PERFORMANCE_PERIODS.map((p) => (
          <ToggleGroupItem key={p} value={p} className="px-2.5 text-xs" aria-label={PERFORMANCE_PERIOD_LABELS[p].long}>
            {PERFORMANCE_PERIOD_LABELS[p].short}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

/** `?vs=`: a market comparison fund, or "none"; the default (the S&P 500) leaves the address clean. */
function BenchmarkPicker({ value }: { value: BenchmarkId | null }) {
  const [pending, set] = useParam();
  return (
    <div className="flex items-center gap-2">
      {pending && <Spinner className="size-3.5 text-muted-foreground" />}
      <Select value={value ?? "none"} onValueChange={(v) => set("vs", v === DEFAULT_BENCHMARK ? null : v)}>
        <SelectTrigger size="sm" aria-label="Compare with" className="min-w-0">
          <span className="text-muted-foreground">Compare with</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {BENCHMARK_IDS.map((id) => (
            <SelectItem key={id} value={id}>
              {BENCHMARKS[id].label}
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value="none">Nothing</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

function PerformanceChart({ series, currency, benchmark }: { series: ChartPoint[]; currency: string; benchmark: string | null }) {
  const gid = useId().replace(/:/g, "");
  const withYear = series.length > 1 && diffDays(series[series.length - 1].date, series[0].date) > 300;
  return (
    <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 260 }}>
      <ComposedChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={`pv-${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={VALUE_COLOR} stopOpacity={0.2} />
            <stop offset="100%" stopColor={VALUE_COLOR} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={GRID_STROKE} />
        <XAxis
          dataKey="date"
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={false}
          minTickGap={40}
          tickFormatter={(d: string) => (withYear ? monthTick(d.slice(0, 7), true) : dayLabel(d))}
        />
        <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} domain={["auto", "auto"]} tickFormatter={(v: number) => axisCents(v, currency)} />
        <Tooltip
          cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
          content={({ active, payload }) => {
            const p = payload?.[0]?.payload as ChartPoint | undefined;
            if (!active || !p) return null;
            const diff = p.benchmarkCents === null ? null : p.valueCents - p.benchmarkCents;
            return (
              <TooltipCard title={dayLabel(p.date, true)}>
                <TooltipRow color={VALUE_COLOR} label="Value" value={formatCents(p.valueCents, { currency })} strong />
                {benchmark && p.benchmarkCents !== null && (
                  <TooltipRow color={BENCHMARK_COLOR} shape="line" label={`In ${benchmark}`} value={formatCents(p.benchmarkCents, { currency })} />
                )}
                <TooltipRow color={INVESTED_COLOR} shape="line" label="Money in" value={formatCents(p.investedCents, { currency })} />
                <TooltipRow
                  label="Growth"
                  value={
                    <span className={p.valueCents - p.investedCents > 0 ? "text-inflow" : p.valueCents - p.investedCents < 0 ? "text-outflow" : ""}>
                      {formatCents(p.valueCents - p.investedCents, { currency, signDisplay: "exceptZero" })}
                    </span>
                  }
                />
                {diff !== null && (
                  <TooltipRow
                    label="Yours compared"
                    value={<span className={diff > 0 ? "text-inflow" : diff < 0 ? "text-outflow" : ""}>{formatCents(diff, { currency, signDisplay: "exceptZero" })}</span>}
                  />
                )}
              </TooltipCard>
            );
          }}
        />
        <Area
          type="monotone"
          dataKey="valueCents"
          stroke={VALUE_COLOR}
          strokeWidth={2}
          fill={`url(#pv-${gid})`}
          activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
          isAnimationActive={false}
        />
        <Line
          type="stepAfter"
          dataKey="investedCents"
          stroke={INVESTED_COLOR}
          strokeWidth={1.5}
          strokeDasharray="4 3"
          dot={false}
          activeDot={{ r: 3, strokeWidth: 2, stroke: "var(--card)", fill: INVESTED_COLOR }}
          isAnimationActive={false}
        />
        {benchmark && (
          <Line
            type="monotone"
            dataKey="benchmarkCents"
            stroke={BENCHMARK_COLOR}
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)", fill: BENCHMARK_COLOR }}
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function ComparisonRows({ bm, label, funds, to, currency }: { bm: BenchmarkView; label: string; funds: string; to: string; currency: string }) {
  if (bm.status !== "ok") {
    return (
      <Row
        label={`In ${label}`}
        hint={
          bm.status === "no_history" || !bm.indexFrom
            ? "Its prices arrive with the next quote refresh"
            : `Its prices here start ${dayLabel(bm.indexFrom, true)}: pick a shorter period`
        }
      >
        <span className="text-muted-foreground">—</span>
      </Row>
    );
  }
  const earlier = bm.asOf !== null && bm.asOf !== to;
  return (
    <>
      <Row label={`In ${label}`} hint={earlier && bm.asOf ? `${funds}, both at the close on ${dayLabel(bm.asOf, true)}` : `${funds}, the same money on the same days`}>
        <Money cents={bm.benchmarkCents} currency={currency} hideCents />
      </Row>
      <Row
        label="Yours compared"
        hint={
          <>
            Return <SignedPct bps={bm.yoursReturnBps} /> against <SignedPct bps={bm.benchmarkReturnBps} />
          </>
        }
        strong
      >
        <Money cents={bm.yoursCents - bm.benchmarkCents} currency={currency} hideCents tone="flow" />
      </Row>
    </>
  );
}

export function PerformanceCard({ view, currency }: { view: PerformanceView; currency: string }) {
  const s = view.summary;
  const first = view.series[0];
  const partial = view.trackedFrom !== null && view.trackedFrom > view.from;
  const enough = view.series.length >= 2;
  const label = PERFORMANCE_PERIOD_LABELS[view.period];
  const balanceOnly = view.accounts.filter((a) => a.method === "balance" && a.trackedFrom).length;
  const bm = view.benchmark;
  const bmInfo = bm ? BENCHMARKS[bm.id] : null;
  const compared = bm?.status === "ok" && bmInfo ? bmInfo.label : null;

  return (
    <Card className="mb-4 gap-4">
      <CardHeader>
        <CardTitle>Performance</CardTitle>
        <CardDescription className="col-start-1">
          {!view.trackedFrom
            ? "Starts with the first recorded balance"
            : partial
              ? `Since ${dayLabel(view.trackedFrom, true)}, when tracking began`
              : `Over ${label.long}, from ${dayLabel(view.from, true)}`}
        </CardDescription>
        <CardAction className="@max-md/card-header:col-start-1 @max-md/card-header:row-span-1 @max-md/card-header:row-start-3 @max-md/card-header:mt-2 @max-md/card-header:justify-self-start">
          <PeriodPicker period={view.period} />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 rounded-full" style={{ background: VALUE_COLOR }} aria-hidden /> Value
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 border-t-[1.5px] border-dashed" style={{ borderColor: INVESTED_COLOR }} aria-hidden /> Money in: the start value plus
                everything added since
              </span>
              {compared && bmInfo && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: BENCHMARK_COLOR }} aria-hidden />
                  <span>
                    The same money in {compared} <span className="whitespace-nowrap">({benchmarkFunds(bmInfo)})</span>
                  </span>
                </span>
              )}
            </div>
            {view.trackedFrom && <BenchmarkPicker value={view.compareWith} />}
          </div>
          <div
            className="h-60 w-full sm:h-64"
            role="img"
            aria-label={`Investment value and money in${compared ? `, and the same money in ${compared}` : ""}, ${label.long}`}
          >
            {enough ? (
              <PerformanceChart series={view.series} currency={currency} benchmark={compared} />
            ) : (
              <div className="grid h-full place-items-center rounded-lg border border-dashed border-hairline px-6 text-center text-sm text-muted-foreground">
                {view.trackedFrom
                  ? "Performance needs two days of recorded balances. Check back tomorrow."
                  : "No recorded balances yet. Balances are recorded every day, and performance starts with the first one."}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <dl className="divide-y divide-hairline">
            {s.startCents !== 0 || s.openedCents === 0 ? (
              <Row label={`Value on ${dayLabel(view.from, true)}`}>
                <Money cents={s.startCents} currency={currency} hideCents />
              </Row>
            ) : null}
            {s.openedCents !== 0 && (
              <Row
                label={s.startCents === 0 ? "Value when tracking began" : "Accounts tracked since"}
                hint={s.startCents === 0 && first ? dayLabel(first.date, true) : "Their first recorded balances"}
              >
                <Money cents={s.openedCents} currency={currency} hideCents />
              </Row>
            )}
            <Row label={s.addedCents < 0 ? "Money taken out" : "Money added"} hint="Contributions, withdrawals, transfers">
              <Money cents={s.addedCents} currency={currency} hideCents signDisplay="exceptZero" />
            </Row>
            <Row
              label="Growth"
              hint={
                s.incomeCents || s.feesCents ? (
                  <>
                    {s.incomeCents !== 0 && (
                      <>
                        <span className="num">{formatCents(s.incomeCents, { currency, hideCents: true })}</span> dividends &amp; interest
                      </>
                    )}
                    {s.incomeCents !== 0 && s.feesCents !== 0 && " · "}
                    {s.feesCents !== 0 && (
                      <>
                        <span className="num">{formatCents(s.feesCents, { currency, hideCents: true })}</span> fees
                      </>
                    )}
                  </>
                ) : (
                  "Price moves, dividends, interest, fees"
                )
              }
            >
              <Money cents={s.growthCents} currency={currency} hideCents tone="flow" />
            </Row>
            <Row label="Value now" strong>
              <Money cents={s.endCents} currency={currency} hideCents />
            </Row>
            <Row
              label="Return"
              hint={
                s.annualizedBps !== null ? (
                  <>
                    <SignedPct bps={s.annualizedBps} /> a year
                  </>
                ) : (
                  "Growth over the money invested"
                )
              }
              strong
            >
              <SignedPct bps={s.returnBps} />
            </Row>
            {bm && bmInfo && <ComparisonRows bm={bm} label={bmInfo.label} funds={benchmarkFunds(bmInfo)} to={view.to} currency={currency} />}
          </dl>
        </div>

        <p className="text-xs text-muted-foreground lg:col-span-2">
          Growth is whatever changed the value besides money moving in or out. For accounts with holdings, that means price moves on the
          shares already held, plus dividends, interest and fees; any other change counts as money added or taken out, even when the
          institution doesn&rsquo;t report it.
          {balanceOnly > 0 &&
            ` ${balanceOnly === 1 ? "One account reports" : `${balanceOnly} accounts report`} only a balance, so only linked transfers and reported contributions count as money in or out there.`}{" "}
          The return weighs each dollar by how long it was invested.
          {compared && bm && bmInfo && (
            <>
              {" "}
              The comparison puts the same money into {compared} on the same days
              {bmInfo.parts.length > 1 ? ` (brought back to ${bmInfo.parts.map((p) => p.weightBps / 100).join("/")} every day)` : ""}: the start value, then
              each dollar added or taken out at that day&rsquo;s close, with dividends reinvested. The fund&rsquo;s own costs are in its prices; taxes
              and trading costs aren&rsquo;t counted.
              {bm.ranOutOn && ` On ${dayLabel(bm.ranOutOn, true)}, more was taken out than it would have held.`}
              {bm.stale && bm.asOf && ` Its newest price is from ${dayLabel(bm.asOf, true)}.`}
            </>
          )}
        </p>
      </CardContent>
    </Card>
  );
}
