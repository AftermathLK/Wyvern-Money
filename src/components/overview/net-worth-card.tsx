"use client";

import { TrendingDown, TrendingUp } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents, dayLabel, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { NetWorthDelta } from "@/lib/data/overview";
import type { NetWorthPoint } from "@/lib/data/reports";
import { addDays } from "@/lib/dates";
import { formatBps, formatCents, percentBps } from "@/lib/money";
import { cn } from "@/lib/utils";

const RANGES = ["1M", "3M", "6M", "YTD", "1Y", "ALL"] as const;
type Range = (typeof RANGES)[number];
type View = "networth" | "split";

function rangeStart(range: Range, today: string): string | null {
  switch (range) {
    case "1M":
      return addDays(today, -30);
    case "3M":
      return addDays(today, -91);
    case "6M":
      return addDays(today, -182);
    case "YTD":
      return addDays(`${today.slice(0, 4)}-01-01`, -1); // the badge's start: where last year ended
    case "1Y":
      return addDays(today, -365);
    default:
      return null;
  }
}

export function DeltaBadge({ delta, currency }: { delta: NetWorthDelta; currency: string }) {
  if (delta.deltaCents === null) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-hairline px-2 py-0.5 text-xs text-muted-foreground">
        {delta.label} <span className="num">—</span>
      </span>
    );
  }
  const up = delta.deltaCents >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  const pct = delta.baseCents ? percentBps(delta.deltaCents, Math.abs(delta.baseCents)) : null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        up ? "bg-inflow-muted text-inflow" : "bg-outflow-muted text-outflow",
      )}
      title={`Change over ${delta.label}`}
    >
      <Icon className="size-3" aria-hidden />
      <span className="num">{formatCents(delta.deltaCents, { currency, signDisplay: "exceptZero", hideCents: true })}</span>
      {pct !== null && <span className="num opacity-80">({formatBps(pct, { signDisplay: "exceptZero" })})</span>}
      <span className="text-muted-foreground">{delta.label}</span>
    </span>
  );
}

export function NetWorthCard({
  current,
  assets,
  liabilities,
  deltas,
  series,
  today,
  currency,
  scopeLabel,
}: {
  current: number;
  assets: number;
  liabilities: number;
  deltas: NetWorthDelta[];
  series: NetWorthPoint[];
  today: string;
  currency: string;
  scopeLabel: string;
}) {
  const [range, setRange] = useState<Range>("6M");
  const [view, setView] = useState<View>("networth");
  const gid = useId().replace(/:/g, "");

  const data = useMemo(() => {
    const start = rangeStart(range, today);
    const pts = start ? series.filter((p) => p.date >= start) : series;
    return pts.map((p) => ({ ...p, liabilitiesAbs: -p.liabilities }));
  }, [series, range, today]);
  // Accounts without history this far back count at their earliest known balance (reports.ts):
  // `count` is how many at the range's start, `until` the first day all of them have history.
  const partial = useMemo(() => {
    const idx = data.findLastIndex((p) => p.estimated > 0);
    if (idx < 0) return null;
    return { count: data[0].estimated, until: data[idx + 1]?.date ?? null };
  }, [data]);
  const first = data[0];
  const rangeDelta = first ? current - first.netWorth : null;
  const spanDays = data.length > 1 ? Math.round((Date.parse(data[data.length - 1].date) - Date.parse(data[0].date)) / 86_400_000) : 0;
  const withYear = spanDays > 300;

  return (
    <Card className="gap-4">
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm text-muted-foreground">Net worth · {scopeLabel}</div>
            <Money cents={current} currency={currency} className="mt-1 block text-4xl font-semibold tracking-tight sm:text-5xl" />
            <div className="mt-3 flex flex-wrap gap-1.5">
              {deltas.map((d) => (
                <DeltaBadge key={d.label} delta={d} currency={currency} />
              ))}
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Assets</dt>
            <dd className="text-right">
              <Money cents={assets} currency={currency} hideCents />
            </dd>
            <dt className="text-muted-foreground">Liabilities</dt>
            <dd className="text-right">
              <Money cents={liabilities} currency={currency} tone="balance" hideCents />
            </dd>
          </dl>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={view}
            onValueChange={(v) => v && setView(v as View)}
            aria-label="Chart view"
          >
            <ToggleGroupItem value="networth">Net worth</ToggleGroupItem>
            <ToggleGroupItem value="split">Assets vs. liabilities</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup type="single" size="sm" value={range} onValueChange={(v) => v && setRange(v as Range)} aria-label="Time range">
            {RANGES.map((r) => (
              <ToggleGroupItem key={r} value={r} className="px-2.5 text-xs">
                {r}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        <div className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1">
          {view === "networth" ? (
            rangeDelta !== null && (
              <span className="text-xs text-muted-foreground">
                <Money cents={rangeDelta} currency={currency} tone="flow" hideCents className="font-medium" /> over{" "}
                {range === "ALL" ? "all history" : range}
              </span>
            )
          ) : (
            <>
              <LegendItem color="var(--inflow)" label="Assets" shape="line" />
              <LegendItem color="var(--outflow)" label="Liabilities" shape="line" />
            </>
          )}
        </div>

        <div className="h-64 w-full sm:h-72" role="img" aria-label={`Net worth history, ${range}`}>
          {data.length < 2 ? (
            <div className="grid h-full place-items-center rounded-lg border border-dashed border-hairline text-sm text-muted-foreground">
              Not enough history yet — balances are snapshotted daily.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 280 }}>
              <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id={`nw-${gid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--networth)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--networth)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id={`as-${gid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--inflow)" stopOpacity={0.14} />
                    <stop offset="100%" stopColor="var(--inflow)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id={`li-${gid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--outflow)" stopOpacity={0.14} />
                    <stop offset="100%" stopColor="var(--outflow)" stopOpacity={0} />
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
                <YAxis
                  tick={AXIS_TICK}
                  tickLine={false}
                  axisLine={false}
                  width={64}
                  domain={view === "networth" ? ["auto", "auto"] : [0, "auto"]}
                  tickFormatter={(v: number) => axisCents(v, currency)}
                />
                <Tooltip
                  cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as NetWorthPoint | undefined;
                    if (!active || !p) return null;
                    return (
                      <TooltipCard title={dayLabel(p.date, true)}>
                        <TooltipRow color="var(--networth)" label="Net worth" value={formatCents(p.netWorth, { currency })} strong />
                        <TooltipRow color="var(--inflow)" label="Assets" value={formatCents(p.assets, { currency })} />
                        <TooltipRow color="var(--outflow)" label="Liabilities" value={formatCents(p.liabilities, { currency })} />
                        {p.estimated > 0 && (
                          <div className="mt-1 max-w-52 text-muted-foreground">
                            {p.estimated} account{p.estimated === 1 ? "" : "s"} at {p.estimated === 1 ? "its" : "their"} earliest known balance
                          </div>
                        )}
                      </TooltipCard>
                    );
                  }}
                />
                {view === "networth" ? (
                  <Area
                    type="monotone"
                    dataKey="netWorth"
                    stroke="var(--networth)"
                    strokeWidth={2}
                    fill={`url(#nw-${gid})`}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                    isAnimationActive={false}
                  />
                ) : (
                  <>
                    <Area
                      type="monotone"
                      dataKey="assets"
                      stroke="var(--inflow)"
                      strokeWidth={2}
                      fill={`url(#as-${gid})`}
                      activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                      isAnimationActive={false}
                    />
                    <Area
                      type="monotone"
                      dataKey="liabilitiesAbs"
                      stroke="var(--outflow)"
                      strokeWidth={2}
                      fill={`url(#li-${gid})`}
                      activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                      isAnimationActive={false}
                    />
                  </>
                )}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        {partial && data.length >= 2 && (
          <p className="text-xs text-muted-foreground">
            {partial.count === 1
              ? "1 account has no history this far back, so it counts at its earliest known balance until its history starts"
              : `${partial.count} accounts have no history this far back, so each counts at its earliest known balance until its own history starts`}
            {partial.until ? ` (by ${dayLabel(partial.until, true)}${partial.count === 1 ? "" : " for all of them"})` : ""}. Import older statements or a
            balance history to fill {partial.count === 1 ? "it" : "them"} in.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
