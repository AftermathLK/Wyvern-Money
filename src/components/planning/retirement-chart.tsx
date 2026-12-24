"use client";

import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents } from "@/components/charts/chart-kit";
import { formatCents } from "@/lib/money";

export interface SavingsPoint {
  age: number;
  year: number;
  /** Cents, in the units the chart shows. */
  value: number;
}

export interface SavingsSeries {
  key: string;
  label: string;
  color: string;
  points: SavingsPoint[];
  retireAge: number;
}

/** Round numbers from zero to a little past the top, at most seven of them. */
function ticksTo(top: number): number[] {
  if (top <= 0) return [0, 100_000];
  const power = 10 ** Math.floor(Math.log10(top));
  const step = [0.1, 0.2, 0.25, 0.5, 1].map((m) => m * power).find((s) => Math.ceil(top / s) <= 6) ?? 2 * power;
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
}

/** Savings by age: one plan as an area with its retirement marked, or several plans as lines side by side. */
export function SavingsChart({ series, currency, label }: { series: SavingsSeries[]; currency: string; label: string }) {
  const single = series.length === 1;
  const byAge = new Map<number, Record<string, number>>();
  for (const s of series) {
    for (const p of s.points) byAge.set(p.age, { ...(byAge.get(p.age) ?? { age: p.age, year: p.year }), [s.key]: p.value });
  }
  const data = [...byAge.values()].sort((a, b) => a.age - b.age);
  const top = Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.value)));
  const ticks = ticksTo(top * 1.02);
  const first = data[0]?.age ?? 0;
  const last = data[data.length - 1]?.age ?? 0;
  const step = last - first > 40 ? 10 : 5;
  const ageTicks: number[] = [];
  for (let a = Math.ceil(first / step) * step; a <= last; a += step) ageTicks.push(a);

  return (
    <div className="grid gap-2">
      {!single && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {series.map((s) => (
            <LegendItem key={s.key} color={s.color} shape="line" label={s.label} />
          ))}
        </div>
      )}
      <div className="h-64 w-full" role="img" aria-label={label}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 256 }}>
          <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="age" type="number" domain={[first, last]} ticks={ageTicks} tick={AXIS_TICK} tickLine={false} axisLine={false} />
            <YAxis
              domain={[0, ticks[ticks.length - 1]]}
              ticks={ticks}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={60}
              tickFormatter={(v: number) => axisCents(v, currency)}
            />
            {single && (
              <ReferenceLine
                x={series[0].retireAge}
                stroke="var(--muted-foreground)"
                strokeDasharray="4 3"
                label={{ value: "Retire", position: "insideTopRight", fill: "var(--muted-foreground)", fontSize: 11 }}
              />
            )}
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as Record<string, number> | undefined;
                if (!active || !r) return null;
                return (
                  <TooltipCard title={`Age ${r.age} · ${r.year}`}>
                    {series
                      .filter((s) => r[s.key] !== undefined)
                      .map((s) => (
                        <TooltipRow
                          key={s.key}
                          color={s.color}
                          shape="line"
                          label={single ? "Savings" : s.label}
                          value={formatCents(Math.round(r[s.key]), { currency, hideCents: true })}
                        />
                      ))}
                  </TooltipCard>
                );
              }}
            />
            {series.map((s) =>
              single ? (
                <Area
                  key={s.key}
                  type="linear"
                  dataKey={s.key}
                  stroke={s.color}
                  strokeWidth={2}
                  fill={s.color}
                  fillOpacity={0.12}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                  isAnimationActive={false}
                />
              ) : (
                <Line
                  key={s.key}
                  type="linear"
                  dataKey={s.key}
                  stroke={s.color}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                  isAnimationActive={false}
                  connectNulls
                />
              ),
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export interface RangePoint {
  age: number;
  year: number;
  /** Cents, in the units the chart shows: the 10th-90th and 25th-75th percentile markets, the middle one, and the steady return. */
  outer: [number, number];
  inner: [number, number];
  middle: number;
  steady: number;
}

/** A tint of a series colour, for the bands of a range. */
const tint = (color: string, percent: number) => `color-mix(in oklch, ${color} ${percent}%, transparent)`;

/** The range of outcomes by age: 8 markets in 10 and the middle half as bands, the middle market and the steady return as lines. */
export function RangeChart({ points, color, currency, label, retireAge }: { points: RangePoint[]; color: string; currency: string; label: string; retireAge: number | null }) {
  const top = Math.max(0, ...points.flatMap((p) => [p.outer[1], p.steady]));
  const ticks = ticksTo(top * 1.02);
  const first = points[0]?.age ?? 0;
  const last = points[points.length - 1]?.age ?? 0;
  const step = last - first > 40 ? 10 : 5;
  const ageTicks: number[] = [];
  for (let a = Math.ceil(first / step) * step; a <= last; a += step) ageTicks.push(a);
  const money = (v: number) => formatCents(Math.round(v), { currency, hideCents: true });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <LegendItem color={tint(color, 22)} shape="square" label="8 markets in 10" />
        <LegendItem color={tint(color, 45)} shape="square" label="Middle half" />
        <LegendItem color={color} shape="line" label="Middle market" />
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="w-3 border-t border-dashed border-muted-foreground" />
          Steady return
        </span>
      </div>
      <div className="h-64 w-full" role="img" aria-label={label}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 256 }}>
          <ComposedChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="age" type="number" domain={[first, last]} ticks={ageTicks} tick={AXIS_TICK} tickLine={false} axisLine={false} />
            <YAxis
              domain={[0, ticks[ticks.length - 1]]}
              ticks={ticks}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={60}
              tickFormatter={(v: number) => axisCents(v, currency)}
            />
            {retireAge !== null && (
              <ReferenceLine
                x={retireAge}
                stroke="var(--muted-foreground)"
                strokeDasharray="4 3"
                label={{ value: "Retire", position: "insideTopRight", fill: "var(--muted-foreground)", fontSize: 11 }}
              />
            )}
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as RangePoint | undefined;
                if (!active || !r) return null;
                return (
                  <TooltipCard title={`Age ${r.age} · ${r.year}`}>
                    <TooltipRow color={tint(color, 22)} shape="dot" label="Good market, 1 in 10" value={money(r.outer[1])} />
                    <TooltipRow color={tint(color, 45)} shape="dot" label="Middle half" value={`${money(r.inner[0])} – ${money(r.inner[1])}`} />
                    <TooltipRow color={color} shape="line" label="Middle market" value={money(r.middle)} strong />
                    <TooltipRow color={tint(color, 22)} shape="dot" label="Bad market, 1 in 10" value={money(r.outer[0])} />
                    <TooltipRow color="var(--muted-foreground)" shape="line" label="Steady return" value={money(r.steady)} />
                  </TooltipCard>
                );
              }}
            />
            <Area type="linear" dataKey="outer" stroke="none" fill={color} fillOpacity={0.22} isAnimationActive={false} activeDot={false} />
            <Area type="linear" dataKey="inner" stroke="none" fill={color} fillOpacity={0.3} isAnimationActive={false} activeDot={false} />
            <Line type="linear" dataKey="steady" stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
            <Line
              type="linear"
              dataKey="middle"
              stroke={color}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
