"use client";

import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { EmptyReport } from "@/components/reports/stat-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { dayLabel, formatDateLong, type ISODate } from "@/lib/dates";
import {
  electionOptions,
  evenElection,
  formatPercent,
  fromCheck,
  LIMIT_SLACK,
  pace,
  parseElection,
  type ContributionPast,
  type ContributionPlan,
  type ContributionSettings,
  type ContributionYear,
  type Election,
  type Pace,
} from "@/lib/finance/contributions";
import { centsToDecimalString, formatCents, sumCents, type Cents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ContributionChart } from "./contribution-chart";
import { ContributionSettingsDialog, COVERAGE_LABELS, CoverageQuestion } from "./contribution-settings";

export function ContributionsView({
  plan,
  settings,
  currency,
  year,
}: {
  plan: ContributionPlan | null;
  settings: ContributionSettings;
  currency: string;
  year: number | null;
}) {
  const [picked, setPicked] = useState(year);
  const [editing, setEditing] = useState(false);
  if (!plan) {
    return (
      <EmptyReport>
        <span>
          No 401(k) or HSA yet. Add paystubs that show either on the{" "}
          <Link href="/taxes/paystubs" className="underline underline-offset-2">
            Paystubs
          </Link>{" "}
          tab.
        </span>
      </EmptyReport>
    );
  }
  const years = plan.employer ? plan.years : plan.years.slice(0, 1);
  const y = years.find((x) => x.year === picked) ?? years[0];
  const choose = (v: string) => {
    setPicked(Number(v));
    // In the address (bookmarkable), without a server round trip.
    window.history.replaceState(null, "", Number(v) === years[0].year ? window.location.pathname : `?year=${v}`);
  };
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {years.length > 1 && (
          <ToggleGroup type="single" variant="outline" size="sm" value={String(y.year)} onValueChange={(v) => v && choose(v)} aria-label="Year">
            {years.map((x) => (
              <ToggleGroupItem key={x.year} value={String(x.year)} className="num px-3 text-xs">
                {x.year}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          <SlidersHorizontal /> Your limits
        </Button>
        <p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
          From your {plan.stubs} {plan.stubs === 1 ? "paystub" : "paystubs"}, the newest from {formatDateLong(plan.asOf)}, and just for you: nobody else in the household
          sees this.
        </p>
      </div>
      {!plan.employer && (
        <Note>Your newest paystubs don&apos;t show regular pay coming in, so the checks still to come aren&apos;t worked out: these are the totals so far.</Note>
      )}
      {plan.others.length > 0 && (
        <Note>
          The checks still to come are {plan.employer}&apos;s. What {plan.others.join(" and ")} {plan.others.length === 1 ? "puts" : "put"} in counts once it&apos;s on a
          stub.
        </Note>
      )}
      {plan.hasRetirement && <Retirement key={y.year} plan={plan} y={y} currency={currency} />}
      {plan.hasHsa && <Hsa plan={plan} y={y} settings={settings} currency={currency} />}
      {!plan.hasRetirement && !plan.hasHsa && <Note>Your paystubs of this year and last show no 401(k) or HSA.</Note>}
      {plan.moved && y.year > plan.years[0].year && plan.moved.due.startsWith(String(y.year)) && (
        <Note>
          The {dayLabel(plan.moved.due)} check is counted in {y.year - 1}: that day is a holiday, so it lands on {dayLabel(plan.moved.date)}. If your payroll dates it in
          January, {y.year} has {y.checks.length + 1} checks.
        </Note>
      )}
      {plan.past.length > 0 && <Past years={plan.past} currency={currency} />}
      {editing && <ContributionSettingsDialog settings={settings} onClose={() => setEditing(false)} />}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function Stat({ label, children, hint }: { label: React.ReactNode; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-hairline px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num mt-0.5 text-lg font-semibold">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** What's in (solid) and what the checks to come would add (lighter), against the limit. */
function Meter({ soFar, total, limit, label }: { soFar: Cents; total: Cents; limit: Cents; label: string }) {
  const width = (c: Cents) => `${Math.min(100, Math.max(0, (c * 100) / limit))}%`;
  return (
    <div className="relative h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={label}>
      <div className="absolute inset-y-0 left-0 rounded-full bg-primary/35" style={{ width: width(total) }} />
      <div className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: width(soFar) }} />
    </div>
  );
}

const lastOf = <T,>(list: readonly T[]): T => list[list.length - 1];
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const electionText = (e: Election, currency: string) => (e.kind === "percent" ? formatPercent(e.bps) : formatCents(e.cents, { currency }));
const isFull = (from: Cents, limit: Cents) => from >= limit - LIMIT_SLACK;

/** What a pace comes to: the day the limit is reached, or what the year ends with. */
function Outcome({ p, limit, last, label, currency }: { p: Pace; limit: Cents; last: ISODate; label: React.ReactNode; currency: string }) {
  if (p.reachedOn) {
    return (
      <Stat label={label} hint={p.after > 0 ? `reaches the limit, with ${plural(p.after, "check")} left` : "reaches the limit, on the last check"}>
        {dayLabel(p.reachedOn)}
      </Stat>
    );
  }
  return (
    <Stat label={label} hint={`by ${dayLabel(last)}, ${formatCents(limit - p.total, { currency })} under the limit`}>
      <Money cents={p.total} currency={currency} />
    </Stat>
  );
}

/** How the year ends if the check that lands just before New Year's counts in the next one. */
function movedText(plan: ContributionPlan, y: ContributionYear, at: (checks: ContributionYear["checks"]) => Pace, currency: string): string | null {
  const { moved } = plan;
  if (!moved || !y.checks.some((c) => c.date === moved.date) || moved.due.startsWith(String(y.year))) return null;
  const without = at(y.checks.filter((c) => c.date !== moved.date)).total;
  if (at(y.checks).total - without <= LIMIT_SLACK) return null;
  return `The last check is due ${dayLabel(moved.due)}, a holiday, so it's counted on ${dayLabel(moved.date)}. If your payroll dates it in January, it counts for ${y.year + 1} and ${y.year} ends at ${formatCents(without, { currency })}.`;
}

/* ------------------------------------------------------------------------------------------------ */
/* 401(k)                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

const MATCH_NOTE =
  "If your employer matches what you put in each check, the match usually stops when your own money does, unless the plan makes it up after the year ends (a “true-up”). Your stubs don't say which; your plan or HR can.";

function Retirement({ plan, y, currency }: { plan: ContributionPlan; y: ContributionYear; currency: string }) {
  const { limits, checks } = y;
  const limit = limits.deferral;
  const money = (c: Cents, hideCents = false) => formatCents(c, { currency, hideCents });
  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">401(k) in {y.year}</CardTitle>
        <CardDescription>
          {limit === null
            ? `No ${y.year} limit is known here.`
            : `The ${y.year} limit is ${money(limit, true)}${limits.catchUp ? `, ${money(limits.catchUp, true)} of it catch-up` : ""}. It's for your own money, pre-tax and Roth together: an employer's match doesn't count.`}
          {limits.from && ` ${y.year}'s isn't announced yet, so this is ${limits.from}'s.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4 px-4">
        {limit === null ? (
          <Stat label="In so far">
            <Money cents={y.retirement} currency={currency} />
          </Stat>
        ) : isFull(y.retirement, limit) ? (
          <RetirementFull y={y} limit={limit} currency={currency} />
        ) : checks.length === 0 ? (
          <>
            <Stat label="In so far" hint={`${money(limit - y.retirement)} under the limit`}>
              <Money cents={y.retirement} currency={currency} />
            </Stat>
            <Meter soFar={y.retirement} total={y.retirement} limit={limit} label={`${money(y.retirement)} of ${money(limit)}`} />
          </>
        ) : (
          <RetirementPace plan={plan} y={y} limit={limit} currency={currency} />
        )}
      </CardContent>
    </Card>
  );
}

/** The year so far for the chart: from nothing on New Year's Day, flat from the last stub that moved it to `through`. */
function soFarPoints(y: ContributionYear, through: ISODate | null) {
  const start = { date: `${y.year}-01-01`, cents: 0 };
  const last = y.points.at(-1) ?? start;
  return [start, ...y.points, ...(through && through > last.date ? [{ date: through, cents: last.cents }] : [])];
}

/** The limit is reached: nothing left to pace. */
function RetirementFull({ y, limit, currency }: { y: ContributionYear; limit: Cents; currency: string }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Stat label="In so far" hint={y.reachedOn ? `the limit, reached on the ${dayLabel(y.reachedOn)} check` : "the limit"}>
          <Money cents={y.retirement} currency={currency} />
        </Stat>
        {y.checks.length > 0 && (
          <Stat label={`Checks left in ${y.year}`} hint="nothing more goes in from them">
            {y.checks.length}
          </Stat>
        )}
      </div>
      <ContributionChart year={y.year} limit={limit} soFar={soFarPoints(y, y.checks.at(-1)?.date ?? null)} now={null} other={null} currency={currency} />
      <Note>{MATCH_NOTE}</Note>
    </>
  );
}

function RetirementPace({ plan, y, limit, currency }: { plan: ContributionPlan; y: ContributionYear; limit: Cents; currency: string }) {
  const { checks, retirement: from } = y;
  // What came out before the limit goes on next year; this year, only what still comes out.
  const now = plan.stopped && y.year === plan.years[0].year ? null : plan.election;
  const [kind, setKind] = useState<Election["kind"]>(now?.kind ?? "percent");
  const [text, setText] = useState("");
  const [extraOn, setExtraOn] = useState(true);

  const money = (c: Cents) => formatCents(c, { currency });
  const usual = (e: Election) => `${money(fromCheck(e, plan.usualPay))} of a usual check`;
  const extras = checks.filter((c) => c.extra > 0);
  const withExtra = extraOn && extras.length > 0;
  const run = (e: Election) => pace(from, limit, checks, e, withExtra);

  const nowPace = now && run(now);
  const even = evenElection(from, limit, checks, kind, withExtra);
  const evenWithout = withExtra ? evenElection(from, limit, checks, kind, false) : null;
  const options = electionOptions(from, limit, checks, now, kind, withExtra);
  const typed = parseElection(text, kind);
  const other = typed ?? even;

  const started = plan.asOf.startsWith(String(y.year));
  const soFar = soFarPoints(y, started ? plan.asOf : null);
  const ahead = (p: Pace) => [{ date: lastOf(soFar).date, cents: from }, ...p.points];
  const moved = now && movedText(plan, y, (list) => pace(from, limit, list, now, withExtra), currency);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {started ? (
          <Stat label="In so far" hint={`${money(limit - from)} to go, ${plural(checks.length, "check")} left`}>
            <Money cents={from} currency={currency} />
          </Stat>
        ) : (
          <Stat label={`Checks in ${y.year}`} hint={`${dayLabel(checks[0].date)} to ${dayLabel(lastOf(checks).date)}`}>
            {checks.length}
          </Stat>
        )}
        {now && nowPace ? (
          <Outcome p={nowPace} limit={limit} last={lastOf(checks).date} label={`At today's ${electionText(now, currency)} a check`} currency={currency} />
        ) : (
          <Stat label="Going in now" hint="your newest check put nothing in">
            —
          </Stat>
        )}
        <Stat
          label="To reach it on the last check"
          hint={even ? (even.kind === "percent" ? usual(even) : "a check") : `no ${kind === "percent" ? "percent" : "amount"} of the checks left gets there`}
        >
          {even ? electionText(even, currency) : "—"}
        </Stat>
      </div>
      {started && (
        <Meter
          soFar={from}
          total={nowPace?.total ?? from}
          limit={limit}
          label={`${money(from)} of ${money(limit)} so far, about ${money(nowPace?.total ?? from)} by the end of ${y.year}`}
        />
      )}

      {extras.length > 0 && (
        <div className="flex items-start gap-2.5">
          <Switch id="extra-pay" checked={extraOn} onCheckedChange={setExtraOn} className="mt-0.5" />
          <div className="grid gap-0.5">
            <Label htmlFor="extra-pay" className="font-normal">
              Count extra pay like the last year&apos;s
            </Label>
            <p className="text-xs text-muted-foreground">
              {plural(extras.length, "check")} paid {money(sumCents(extras.map((c) => c.extra)))} over the usual (bonuses, overtime), and your 401(k) took its percent of
              that too. It may not come again.
              {even?.kind === "percent" && evenWithout?.kind === "percent" && evenWithout.bps !== even.bps && ` Without it, the last-check figure is ${formatPercent(evenWithout.bps)}.`}
            </p>
          </div>
        </div>
      )}

      <div className="-mx-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-hairline text-xs text-muted-foreground">
              <th className="px-4 py-1.5 text-left font-normal">Each check</th>
              <th className="px-2 py-1.5 text-right font-normal">Reaches the limit</th>
              <th className="py-1.5 pl-2 pr-4 text-right font-normal">By the end of {y.year}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {options.map((o) => (
              <tr key={`${o.election.kind}-${electionText(o.election, currency)}`}>
                <td className="px-4 py-2 align-top">
                  <span className="num font-medium">{electionText(o.election, currency)}</span>
                  {o.now && (
                    <Badge variant="secondary" className="ml-2">
                      Now
                    </Badge>
                  )}
                  {o.election.kind === "percent" && <span className="block text-[11px] tabular-nums text-muted-foreground">{usual(o.election)}</span>}
                </td>
                <ResultCells p={o.pace} limit={limit} currency={currency} />
              </tr>
            ))}
            <tr>
              <td className="px-4 py-2 align-top">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="try-election" className="text-xs font-normal text-muted-foreground">
                    Try
                  </Label>
                  <Input
                    id="try-election"
                    inputMode="decimal"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    aria-invalid={!!text.trim() && !typed}
                    className="num h-8 w-20 text-right"
                    placeholder={even ? (even.kind === "percent" ? String(Math.ceil(even.bps / 100)) : centsToDecimalString(even.cents)) : ""}
                  />
                  <ToggleGroup
                    type="single"
                    size="sm"
                    value={kind}
                    onValueChange={(v) => {
                      if (!v) return;
                      setKind(v as Election["kind"]);
                      setText("");
                    }}
                    aria-label="Percent or amount"
                  >
                    <ToggleGroupItem value="percent" className="px-2 text-xs" aria-label="Percent of pay">
                      %
                    </ToggleGroupItem>
                    <ToggleGroupItem value="amount" className="px-2 text-xs" aria-label="Amount a check">
                      $
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
                {typed?.kind === "percent" && <span className="block pt-1 text-[11px] tabular-nums text-muted-foreground">{usual(typed)}</span>}
              </td>
              {typed ? <ResultCells p={run(typed)} limit={limit} currency={currency} /> : <td colSpan={2} />}
            </tr>
          </tbody>
        </table>
      </div>

      <ContributionChart
        year={y.year}
        limit={limit}
        soFar={soFar}
        now={now && nowPace ? { label: `At today's ${electionText(now, currency)}`, points: ahead(nowPace) } : null}
        other={other ? { label: `At ${electionText(other, currency)}${typed ? "" : ", to reach it on the last check"}`, points: ahead(run(other)) } : null}
        currency={currency}
      />

      {moved && <Note>{moved}</Note>}
      {nowPace?.reachedOn && nowPace.after > 0 && <Note>{MATCH_NOTE}</Note>}
    </>
  );
}

function ResultCells({ p, limit, currency }: { p: Pace; limit: Cents; currency: string }) {
  return (
    <>
      <td className="px-2 py-2 text-right align-top">
        {p.reachedOn ? <span className="num">{dayLabel(p.reachedOn)}</span> : <span className="text-muted-foreground">No</span>}
        {p.reachedOn && <span className="block text-[11px] text-muted-foreground">{p.after > 0 ? `${plural(p.after, "check")} left` : "the last check"}</span>}
      </td>
      <td className="py-2 pl-2 pr-4 text-right align-top">
        <Money cents={p.total} currency={currency} />
        {!p.reachedOn && <span className="num block text-[11px] text-muted-foreground">{formatCents(limit - p.total, { currency })} under</span>}
      </td>
    </>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* HSA                                                                                              */
/* ------------------------------------------------------------------------------------------------ */

function Hsa({ plan, y, settings, currency }: { plan: ContributionPlan; y: ContributionYear; settings: ContributionSettings; currency: string }) {
  const { limits, checks, hsaOwn, hsaEmployer, hsaExpected } = y;
  const limit = limits.hsa;
  const money = (c: Cents, hideCents = false) => formatCents(c, { currency, hideCents });
  const soFar = hsaOwn + hsaEmployer;
  const from = soFar + hsaExpected;
  const now: Election = { kind: "amount", cents: plan.hsaPerCheck };
  const at = (list: ContributionYear["checks"]) => pace(from, limit, list, now, false);
  const p = at(checks);
  const even = limit === null ? null : evenElection(from, limit, checks, "amount", false);
  const moved = movedText(plan, y, at, currency);
  const coming = y.year > plan.years[0].year;
  const label = `At today's ${money(now.cents)} a check`;
  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">HSA in {y.year}</CardTitle>
        <CardDescription>
          {limit === null
            ? "Your money and your employer's together count toward the year's limit."
            : `The ${y.year} limit is ${money(limit, true)} with ${COVERAGE_LABELS[settings.hsaCoverage!].toLowerCase()} coverage${limits.hsaCatchUp ? `, ${money(limits.hsaCatchUp, true)} of it catch-up` : ""}. Your employer's money counts toward it too.`}
          {limit !== null && limits.from && ` ${y.year}'s isn't announced yet, so this is ${limits.from}'s.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4 px-4">
        {settings.hsaCoverage === null && <CoverageQuestion settings={settings} />}
        <div className="grid gap-3 sm:grid-cols-3">
          {coming ? (
            <Stat label="From your employer" hint={hsaExpected > 0 ? `if it's the same as in ${y.year - 1}` : `none in ${y.year - 1}`}>
              {hsaExpected > 0 ? <Money cents={hsaExpected} currency={currency} /> : "—"}
            </Stat>
          ) : (
            <Stat
              label="In so far"
              hint={
                (hsaEmployer > 0 ? `${money(hsaOwn)} yours, ${money(hsaEmployer)} your employer's` : "all of it yours") +
                (hsaExpected > 0 ? `; ${money(hsaExpected)} more from your employer if it's like last year` : "")
              }
            >
              <Money cents={soFar} currency={currency} />
            </Stat>
          )}
          {limit !== null && isFull(from, limit) ? (
            <Stat label="The limit" hint={from - limit > LIMIT_SLACK ? `${money(from - limit)} over it` : "reached"}>
              <Money cents={limit} currency={currency} />
            </Stat>
          ) : !checks.length ? null : !now.cents ? (
            <Stat label="Going in now" hint="none out of your newest checks">
              —
            </Stat>
          ) : limit === null ? (
            <Stat label={label} hint={`by ${dayLabel(lastOf(checks).date)}`}>
              <Money cents={p.total} currency={currency} />
            </Stat>
          ) : (
            <Outcome p={p} limit={limit} last={lastOf(checks).date} label={label} currency={currency} />
          )}
          {limit !== null && checks.length > 0 && !isFull(from, limit) && (
            <Stat label="To reach it on the last check" hint={even ? `a check, over ${plural(checks.length, "check")}` : "no amount of the checks left gets there"}>
              {even ? electionText(even, currency) : "—"}
            </Stat>
          )}
        </div>
        {limit !== null && !coming && (
          <Meter soFar={soFar} total={p.total} limit={limit} label={`${money(soFar)} of ${money(limit)} so far, about ${money(p.total)} by the end of ${y.year}`} />
        )}
        {moved && <Note>{moved}</Note>}
        <Note>
          HSA money for {y.year} can go in until taxes are due in April {y.year + 1}. What you put in outside your paychecks isn&apos;t on your stubs, so it isn&apos;t
          counted here.
        </Note>
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Earlier years                                                                                    */
/* ------------------------------------------------------------------------------------------------ */

function Past({ years, currency }: { years: ContributionPast[]; currency: string }) {
  const hsa = years.some((y) => y.hsaOwn + y.hsaEmployer > 0);
  const head = "px-2 py-1.5 text-right font-normal";
  const cell = "px-2 py-2 text-right align-top";
  const none = <span className="text-muted-foreground">—</span>;
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">Earlier years</CardTitle>
        <CardDescription>What your stubs show went in.</CardDescription>
      </CardHeader>
      <CardContent className="@container px-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-hairline text-xs text-muted-foreground">
              <th className="px-4 py-1.5 text-left font-normal">Year</th>
              <th className={head}>401(k)</th>
              <th className={cn(head, "hidden @md:table-cell")}>Limit</th>
              <th className={cn(head, !hsa && "pr-4")}>Reached</th>
              {hsa && <th className={cn(head, "pr-4")}>HSA</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {years.map((y) => (
              <tr key={y.year}>
                <td className="px-4 py-2 align-top">
                  <span className="num font-medium">{y.year}</span>
                  {y.through && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">through {dayLabel(y.through)}</span>}
                </td>
                <td className={cell}>{y.retirement > 0 ? <Money cents={y.retirement} currency={currency} /> : none}</td>
                <td className={cn(cell, "hidden @md:table-cell")}>{y.limit !== null ? <Money cents={y.limit} currency={currency} hideCents /> : none}</td>
                <td className={cn(cell, "num", !hsa && "pr-4")}>{y.reachedOn ? dayLabel(y.reachedOn) : none}</td>
                {hsa && (
                  <td className={cn(cell, "pr-4")}>
                    {y.hsaOwn + y.hsaEmployer > 0 ? <Money cents={y.hsaOwn + y.hsaEmployer} currency={currency} /> : none}
                    {y.hsaEmployer > 0 && (
                      <span className="num block text-[11px] text-muted-foreground">{formatCents(y.hsaEmployer, { currency, hideCents: true })} from your employer</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
