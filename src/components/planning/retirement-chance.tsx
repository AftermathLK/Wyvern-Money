"use client";

import { Shuffle } from "lucide-react";
import { StatTile } from "@/components/reports/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { SIMULATED_MARKETS, type Projection, type RetirementPlan, type Simulation } from "@/lib/finance/retirement";
import { RangeChart, type RangePoint } from "./retirement-chart";

/** A plan in simulated markets, with the steady projection it is drawn around. */
export interface Chance {
  plan: RetirementPlan;
  projection: Projection;
  sim: Simulation;
}

/** A share of markets as a whole percent that never claims all or none when it isn't. */
export function chanceText(share: number): string {
  if (share >= 1) return "100%";
  if (share <= 0) return "0%";
  const pct = Math.round(share * 100);
  if (pct >= 100) return "over 99%";
  if (pct <= 0) return "under 1%";
  return `${pct}%`;
}

/** Each year of a simulation as chart points, today first, in today's dollars or each year's. */
function pointsOf(sim: Simulation, projection: Projection, today: boolean): RangePoint[] {
  const start = projection.start;
  const points: RangePoint[] = [
    { age: projection.currentAge, year: projection.rows[0]?.year ?? 0, outer: [start, start], inner: [start, start], middle: start, steady: start },
  ];
  sim.years.forEach((y, k) => {
    const d = today ? y.deflator : 1;
    points.push({
      age: y.age + 1,
      year: y.year + 1,
      outer: [y.p10 / d, y.p90 / d],
      inner: [y.p25 / d, y.p75 / d],
      middle: y.p50 / d,
      steady: (projection.rows[k]?.end ?? 0) / d,
    });
  });
  return points;
}

export function ChanceCard({
  chance,
  stale,
  today,
  color,
  currency,
  money,
  onOtherMarkets,
}: {
  /** Null until the browser has run the markets. */
  chance: Chance | null;
  /** The plan changed and the markets are being run again. */
  stale: boolean;
  today: boolean;
  color: string;
  currency: string;
  money: (cents: number) => string;
  onOtherMarkets: () => void;
}) {
  const unitsNote = today ? "today's money" : "money of the day";
  if (!chance) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Chance your savings last</CardTitle>
          <CardDescription>Running {SIMULATED_MARKETS.toLocaleString("en-US")} made-up markets…</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
          <Skeleton className="h-64" />
        </CardContent>
      </Card>
    );
  }
  const { sim, projection, plan } = chance;
  const points = pointsOf(sim, projection, today);
  const retiring = projection.currentAge < plan.retireAge;
  // Savings on retirement day = the end of the year before; with the plan already in retirement, its end instead.
  const at = points.find((p) => p.age === (retiring ? plan.retireAge : plan.endAge)) ?? points[points.length - 1];
  const end = points[points.length - 1];
  const lasting = Math.round(sim.lastsShare * sim.markets);
  const steady = plan.volatilityBps === 0 && plan.retiredVolatilityBps === 0;
  const short = (cents: number) => formatCents(Math.round(cents), { currency, compact: true });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Chance your savings last</CardTitle>
        <CardDescription>
          {sim.markets.toLocaleString("en-US")} made-up markets around your average returns and their ups and downs, in {unitsNote}.
        </CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" onClick={onOtherMarkets} disabled={steady}>
            <Shuffle /> Other markets
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className={cn("grid gap-5 transition-opacity", stale && "opacity-60")} aria-busy={stale}>
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label={`Savings last to ${plan.endAge}`} sub={`in ${lasting.toLocaleString("en-US")} of ${sim.markets.toLocaleString("en-US")} markets`}>
            <span className="num">{chanceText(sim.lastsShare)}</span>
          </StatTile>
          <StatTile
            label="The worst 1 market in 10"
            sub={
              sim.shortByAgeOneInTen === null
                ? `${steady ? "" : "or less "}left at ${plan.endAge}`
                : `${sim.shortByThen.toLocaleString("en-US")} of ${sim.markets.toLocaleString("en-US")} short by then`
            }
          >
            {sim.shortByAgeOneInTen === null ? (
              <span className="num">{money(end.outer[0])}</span>
            ) : (
              <span className="text-warning">Short by {sim.shortByAgeOneInTen}</span>
            )}
          </StatTile>
          <StatTile
            label={retiring ? "The middle market at retirement" : `The middle market at ${plan.endAge}`}
            sub={steady ? "every market the same" : `middle half ${short(at.inner[0])} – ${short(at.inner[1])}`}
          >
            <span className="num">{money(at.middle)}</span>
          </StatTile>
        </div>
        <RangeChart
          points={points}
          color={color}
          currency={currency}
          retireAge={retiring ? plan.retireAge : null}
          label={`The range of your savings by age across ${sim.markets.toLocaleString("en-US")} markets, in ${unitsNote}`}
        />
        <p className="text-xs text-muted-foreground">
          {steady
            ? "With no ups and downs every market is the steady return."
            : "Each year's return is drawn at random around your average, on its own; inflation stays steady. Ups and downs pull the middle market below the steady line even with the same average return. A range of what your assumptions allow, not a forecast."}
        </p>
      </CardContent>
    </Card>
  );
}
