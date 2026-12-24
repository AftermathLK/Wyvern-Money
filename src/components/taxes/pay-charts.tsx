"use client";

import { Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type BarShapeProps } from "recharts";
import { AXIS_TICK, GRID_STROKE, LegendItem, TooltipCard, TooltipRow, axisCents } from "@/components/charts/chart-kit";
import { CATEGORICAL, CATEGORICAL_OTHER } from "@/components/charts/palette";
import { formatDateLong } from "@/lib/dates";
import { formatRate, PAY_KIND_LABELS, type PayRates, type PayYear } from "@/lib/finance/pay-history";
import { formatBps, formatCents, type Cents } from "@/lib/money";

/** A year so far is drawn lighter, as a month so far is on Reports. */
const PARTIAL_OPACITY = 0.45;

/* ------------------------------------------------------------------------------------------------ */
/* Pay by year                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

type SegmentKey = "regular" | "extra" | "bonus" | "rest";
type YearBar = Record<SegmentKey, Cents> & { year: number; partial: boolean; earned: Cents };

const SEGMENTS: { key: SegmentKey; color: string }[] = [
  { key: "regular", color: CATEGORICAL[0] },
  { key: "extra", color: CATEGORICAL[1] },
  { key: "bonus", color: CATEGORICAL[2] },
  { key: "rest", color: CATEGORICAL_OTHER },
];

/** What a year's pay besides its regular, extra and bonus lines is called. */
export function restLabel(years: readonly Pick<PayYear, "other" | "unlisted">[]): string {
  if (!years.some((y) => y.unlisted > 0)) return PAY_KIND_LABELS.other;
  return years.some((y) => y.other !== 0) ? "Other, or not broken down" : "Not broken down";
}

/** A stacked segment: a gap under every one but the first, rounded only at the top of the bar. */
function Segment({ segment, ...p }: BarShapeProps & { segment: SegmentKey }) {
  const bar = p.payload as unknown as YearBar;
  const { x, y, width, height } = { x: Number(p.x), y: Number(p.y), width: Number(p.width), height: Number(p.height) };
  if (!(height > 0)) return null;
  const drawn = SEGMENTS.filter((s) => bar[s.key] > 0);
  const gap = drawn[0].key === segment ? 0 : Math.min(2, height / 2);
  const h = height - gap;
  const r = drawn[drawn.length - 1].key === segment ? Math.min(4, h, width / 2) : 0;
  const corner = (d: string) => (r ? d : "");
  return (
    <path
      d={`M${x},${y + h}V${y + r}${corner(`Q${x},${y} ${x + r},${y}`)}H${x + width - r}${corner(`Q${x + width},${y} ${x + width},${y + r}`)}V${y + h}Z`}
      fill={p.fill}
      fillOpacity={bar.partial ? PARTIAL_OPACITY : 1}
    />
  );
}

export function PayByYearChart({ years, currency }: { years: PayYear[]; currency: string }) {
  const data: YearBar[] = [...years].reverse().map((y) => ({
    year: y.year,
    partial: y.partial,
    earned: y.earned,
    regular: Math.max(0, y.regular),
    extra: Math.max(0, y.extra),
    bonus: Math.max(0, y.bonus),
    rest: Math.max(0, y.other + y.unlisted),
  }));
  const label = (key: SegmentKey) => (key === "rest" ? restLabel(years) : PAY_KIND_LABELS[key]);
  const shown = SEGMENTS.filter((s) => data.some((d) => d[s.key] > 0));
  // One kind alone isn't told apart from anything: it's simply the pay.
  const colorOf = (s: (typeof SEGMENTS)[number]) => (shown.length === 1 ? CATEGORICAL[0] : s.color);
  const partial = data.find((d) => d.partial);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {shown.length > 1 && shown.map((s) => <LegendItem key={s.key} color={s.color} label={label(s.key)} shape="square" />)}
        {partial && <span className="text-xs text-muted-foreground">Lighter: {partial.year} so far</span>}
      </div>
      <div className="h-60 w-full" role="img" aria-label="Pay by year">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 800, height: 240 }}>
          <BarChart data={data} margin={{ top: 20, right: 8, bottom: 0, left: 0 }} barCategoryGap="30%">
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="year" tick={AXIS_TICK} tickLine={false} axisLine={false} />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} tickCount={4} tickFormatter={(v: number) => axisCents(v, currency)} />
            <Tooltip
              cursor={{ fill: "var(--muted)", opacity: 0.5 }}
              content={({ active, payload }) => {
                const d = payload?.[0]?.payload as YearBar | undefined;
                if (!active || !d) return null;
                return (
                  <TooltipCard title={`${d.year}${d.partial ? " so far" : ""}`}>
                    {shown.length > 1 && [...shown].reverse().map((s) => d[s.key] > 0 && <TooltipRow key={s.key} color={s.color} label={label(s.key)} value={formatCents(d[s.key], { currency })} />)}
                    <TooltipRow label="Pay" value={formatCents(d.earned, { currency })} strong />
                  </TooltipCard>
                );
              }}
            />
            {shown.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                stackId="pay"
                fill={colorOf(s)}
                maxBarSize={56}
                isAnimationActive={false}
                shape={(p: BarShapeProps) => <Segment {...p} segment={s.key} />}
              >
                {i === shown.length - 1 && data.length <= 8 && (
                  <LabelList
                    dataKey="earned"
                    position="top"
                    fill="var(--foreground)"
                    fontSize={11}
                    className="num"
                    formatter={(v) => formatCents(Number(v), { currency, compact: true, hideCents: true })}
                  />
                )}
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* The pay rate over time                                                                           */
/* ------------------------------------------------------------------------------------------------ */

interface RatePoint {
  t: number;
  value: number;
  step: PayRates["steps"][number];
  /** Where a rate starts; the last point is only where the latest one ends. */
  start: boolean;
}

/** Three or four round numbers around the values (in steps of 1, 2 or 5). */
function roundTicks(lo: number, hi: number): number[] {
  const rough = Math.max(hi - lo, hi * 0.02, 0.01) / 2;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const from = Math.max(0, Math.floor(lo / step) * step);
  return Array.from({ length: Math.ceil((hi - from) / step) + 1 }, (_, i) => Math.round((from + i * step) * 100) / 100);
}

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`);
const RATE_COLOR = CATEGORICAL[0];

export function PayRateChart({ rates, currency }: { rates: PayRates; currency: string }) {
  const { steps } = rates;
  const last = steps[steps.length - 1];
  const points: RatePoint[] = steps.map((step) => ({ t: dayNumber(step.from), value: Number(step.rate), step, start: true }));
  if (last.to > last.from) points.push({ t: dayNumber(last.to), value: Number(last.rate), step: last, start: false });
  const values = points.map((p) => p.value);
  const ticks = roundTicks(Math.min(...values), Math.max(...values));
  // A tick on each New Year's Day in the span; the first day's year when there is none.
  const years: number[] = [];
  for (let y = Number(steps[0].from.slice(0, 4)) + 1; y <= Number(last.to.slice(0, 4)); y++) years.push(dayNumber(`${y}-01-01`));
  return (
    <div className="h-48 w-full" role="img" aria-label={`${rates.unit === "hour" ? "Hourly rate" : "Regular pay a check"} over time at ${rates.employer}`}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 192 }}>
        <LineChart data={points} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID_STROKE} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            ticks={years.length ? years : [points[0].t]}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            tickFormatter={(t: number) => String(new Date(t).getUTCFullYear())}
          />
          <YAxis
            domain={[ticks[0], ticks[ticks.length - 1]]}
            ticks={ticks}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={56}
            tickFormatter={(v: number) => formatCents(Math.round(v * 100), { currency, hideCents: ticks.every(Number.isInteger) })}
          />
          <Tooltip
            cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as RatePoint | undefined;
              if (!active || !p) return null;
              return (
                <TooltipCard title={p.start ? `From ${formatDateLong(p.step.from)}` : formatDateLong(p.step.to)}>
                  <TooltipRow color={RATE_COLOR} shape="line" label={rates.unit === "hour" ? "An hour" : "A check"} value={formatRate(p.step.rate, currency)} strong />
                  {p.start && p.step.changeBps !== null && <TooltipRow label="Change" value={formatBps(p.step.changeBps, { signDisplay: "exceptZero" })} />}
                </TooltipCard>
              );
            }}
          />
          <Line
            type="stepAfter"
            dataKey="value"
            stroke={RATE_COLOR}
            strokeWidth={2}
            isAnimationActive={false}
            activeDot={{ r: 5, strokeWidth: 2, stroke: "var(--card)" }}
            dot={({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) =>
              points[index ?? 0]?.start ? <circle key={index} cx={cx} cy={cy} r={4} fill={RATE_COLOR} stroke="var(--card)" strokeWidth={2} /> : <g key={index} />
            }
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
