"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { EmptyReport, StatTile } from "@/components/reports/stat-tile";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dayLabel, formatDateLong, formatMonthLabel } from "@/lib/dates";
import { formatRate, PAY_KIND_LABELS, type BonusYear, type PayHistory, type PayRates, type PayYear } from "@/lib/finance/pay-history";
import { formatBps, formatCents, percentBps, type Cents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PayByYearChart, PayRateChart, restLabel } from "./pay-charts";

const WIDE = "hidden @2xl:table-cell";

export function PayHistoryView({ data, currency }: { data: PayHistory; currency: string }) {
  if (!data.years.length) {
    return (
      <EmptyReport>
        <span>
          No pay yet. Add your paystubs on the{" "}
          <Link href="/taxes/paystubs" className="underline underline-offset-2">
            Paystubs
          </Link>{" "}
          tab, as many years as you have.
        </span>
      </EmptyReport>
    );
  }
  const rates = data.rates.filter((r) => r.steps.length > 1 || r.current);
  const both = rates.length > 0 && data.bonuses.length > 0;
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">
        From your {data.stubs} {data.stubs === 1 ? "paystub" : "paystubs"}, and just for you: nobody else in the household sees this.
      </p>
      {data.withoutLines > 0 && <MissingLines count={data.withoutLines} stubs={data.stubs} />}
      <Tiles data={data} currency={currency} />
      <PayByYear years={data.years} currency={currency} />
      {(rates.length > 0 || data.bonuses.length > 0) && (
        <div className={cn("grid items-start gap-4", both && "lg:grid-cols-2")}>
          {rates.length > 0 && (
            <div className="grid min-w-0 gap-4">
              {rates.map((r) => (
                <Raises key={r.employer} rates={r} named={rates.length > 1} currency={currency} />
              ))}
            </div>
          )}
          {data.bonuses.length > 0 && <Bonuses years={data.bonuses} currency={currency} />}
        </div>
      )}
      <YearDetail years={data.years} currency={currency} />
    </div>
  );
}

/** Stubs saved before the app kept their earnings lines: how to fill them in. */
function MissingLines({ count, stubs }: { count: number; stubs: number }) {
  const all = count === stubs;
  const who = all ? (stubs === 1 ? "Your paystub has" : "Your paystubs have") : `${count} of your ${stubs} paystubs ${count === 1 ? "has" : "have"}`;
  return (
    <p className="flex items-start gap-2 rounded-lg border border-hairline bg-card px-3 py-2 text-xs text-muted-foreground">
      <CircleAlert className="mt-px size-3.5 shrink-0" />
      <span>
        {who} no earnings lines here, so {all ? "raises and bonuses can't be shown" : "a raise or a bonus may be missing"}. Add the PDFs again on the{" "}
        <Link href="/taxes/paystubs" className="underline underline-offset-2">
          Paystubs
        </Link>{" "}
        tab, all at once if you like: the lines are filled in and nothing is added twice.
      </span>
    </p>
  );
}

const perUnit = (r: PayRates) => (r.unit === "hour" ? "an hour" : "a check");
const signed = (bps: number) => formatBps(bps, { signDisplay: "exceptZero" });

const changeText = (y: PayYear) => (y.changeBps === null ? "" : `${signed(y.changeBps)} on ${y.changeFrom === "same time" ? "a year ago" : y.year - 1}`);

function Tiles({ data, currency }: { data: PayHistory; currency: string }) {
  const y = data.years[0];
  const rate = data.rates.find((r) => r.current);
  const step = rate?.steps.at(-1);
  return (
    <div className={cn("grid grid-cols-2 gap-3", rate ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
      {rate && step && (
        <StatTile label="Pay rate" sub={step.changeBps === null ? `since ${formatMonthLabel(step.from.slice(0, 7), "short")}` : `${signed(step.changeBps)} in ${formatMonthLabel(step.from.slice(0, 7), "short")}`}>
          <span className="num">{formatRate(step.rate, currency)}</span> <span className="text-sm font-normal text-muted-foreground">{perUnit(rate)}</span>
        </StatTile>
      )}
      <StatTile label={y.partial ? `${y.year} pay so far` : `${y.year} pay`} sub={changeText(y) || "before anything comes out"}>
        <Money cents={y.earned} currency={currency} hideCents />
      </StatTile>
      <StatTile label={`${y.year} bonuses`} sub={y.bonus > 0 ? `${formatBps(percentBps(y.bonus, y.earned))} of the pay` : y.lines.length ? "none on your stubs" : "no earnings lines here"}>
        {y.bonus > 0 ? <Money cents={y.bonus} currency={currency} hideCents /> : <span className="text-muted-foreground">—</span>}
      </StatTile>
      <StatTile
        label={`${y.year} take-home`}
        sub={`${formatBps(percentBps(y.takeHome, y.earned), { digits: 0 })} of the pay`}
        className={rate ? undefined : "col-span-2 lg:col-span-1"}
      >
        <Money cents={y.takeHome} currency={currency} hideCents />
      </StatTile>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Pay by year                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

function yearNote(y: PayYear): string | null {
  if (y.partial) return `through ${dayLabel(y.through)}`;
  return y.since ? `since ${dayLabel(y.since)}` : null;
}

function PayByYear({ years, currency }: { years: PayYear[]; currency: string }) {
  const listed = years.some((y) => y.regular + y.extra + y.bonus > 0);
  const extra = years.some((y) => y.extra > 0);
  const bonus = years.some((y) => y.bonus > 0);
  const rest = listed && years.some((y) => y.other + y.unlisted > 0);
  const money = (c: Cents) => (c === 0 ? <span className="text-muted-foreground">—</span> : <Money cents={c} currency={currency} hideCents />);
  const head = "px-2 py-1.5 text-right font-normal";
  const cell = "px-2 py-2 text-right align-top";
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">Pay by year</CardTitle>
        <CardDescription>Gross pay, without reimbursements and what isn&apos;t paid out to you (imputed income, your employer&apos;s HSA money).</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 px-0">
        {years.length > 1 && (
          <div className="px-4">
            <PayByYearChart years={years} currency={currency} />
          </div>
        )}
        <div className="@container">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-hairline text-xs text-muted-foreground">
                <th className="px-4 py-1.5 text-left font-normal">Year</th>
                {listed && <th className={cn(head, WIDE)}>{PAY_KIND_LABELS.regular}</th>}
                {extra && <th className={cn(head, WIDE)}>{PAY_KIND_LABELS.extra}</th>}
                {bonus && <th className={cn(head, WIDE)}>Bonuses</th>}
                {rest && <th className={cn(head, WIDE)}>{restLabel(years)}</th>}
                <th className={head}>Pay</th>
                <th className={head}>Change</th>
                <th className={cn(head, "whitespace-nowrap pr-4")}>Take-home</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {years.map((y) => (
                <tr key={y.year}>
                  <td className="px-4 py-2 align-top">
                    <span className="num font-medium">{y.year}</span>
                    {yearNote(y) && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">{yearNote(y)}</span>}
                  </td>
                  {listed && <td className={cn(cell, WIDE)}>{money(y.regular)}</td>}
                  {extra && <td className={cn(cell, WIDE)}>{money(y.extra)}</td>}
                  {bonus && <td className={cn(cell, WIDE)}>{money(y.bonus)}</td>}
                  {rest && <td className={cn(cell, WIDE)}>{money(y.other + y.unlisted)}</td>}
                  <td className={cn(cell, "font-medium")}>{money(y.earned)}</td>
                  <td className={cn(cell, "num")}>
                    {y.changeBps === null ? <span className="text-muted-foreground">—</span> : signed(y.changeBps)}
                    {y.changeFrom === "same time" && <span className="block whitespace-nowrap text-[11px] text-muted-foreground">on a year ago</span>}
                  </td>
                  <td className={cn(cell, "pr-4")}>
                    {money(y.takeHome)}
                    <span className="num block text-[11px] text-muted-foreground">{formatBps(percentBps(y.takeHome, y.earned), { digits: 0 })}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Raises                                                                                           */
/* ------------------------------------------------------------------------------------------------ */

function Raises({ rates, named, currency }: { rates: PayRates; named: boolean; currency: string }) {
  const { steps, unit, overallBps } = rates;
  const first = steps[0];
  const last = steps[steps.length - 1];
  const raises = steps.filter((s) => s.changeBps !== null && s.changeBps > 0).length;
  return (
    <Card className="min-w-0 gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">{named ? `Raises at ${rates.employer}` : "Raises"}</CardTitle>
        <CardDescription>
          {overallBps !== null
            ? `${raises} ${raises === 1 ? "raise" : "raises"} since ${formatDateLong(first.from)}: ${formatRate(first.rate, currency)} to ${formatRate(last.rate, currency)} ${perUnit(rates)} (${signed(overallBps)}).`
            : `${formatRate(last.rate, currency)} ${perUnit(rates)} since ${formatDateLong(first.from)}, the first stub that shows it.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 px-0">
        {steps.length > 1 && (
          <>
            <div className="px-4">
              <PayRateChart rates={rates} currency={currency} />
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y border-hairline text-xs text-muted-foreground">
                  <th className="px-4 py-1.5 text-left font-normal">From the check of</th>
                  <th className="px-2 py-1.5 text-right font-normal">{unit === "hour" ? "An hour" : "A check"}</th>
                  <th className="py-1.5 pl-2 pr-4 text-right font-normal">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {[...steps].reverse().map((s) => (
                  <tr key={s.from}>
                    <td className="num px-4 py-2">{formatDateLong(s.from)}</td>
                    <td className="num px-2 py-2 text-right">{formatRate(s.rate, currency)}</td>
                    <td className="num py-2 pl-2 pr-4 text-right">
                      {s.changeBps === null ? (
                        <span className="text-xs text-muted-foreground">first one here</span>
                      ) : (
                        <span className={s.changeBps > 0 ? "text-inflow" : "text-outflow"}>{signed(s.changeBps)}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {rates.yearCents !== null && rates.current && (
          <p className="px-4 text-xs text-muted-foreground">
            {formatRate(last.rate, currency)} {perUnit(rates)} is <span className="num">{formatCents(rates.yearCents, { currency, hideCents: true })}</span> a year{" "}
            {unit === "hour" ? "at 40 hours a week" : `over ${rates.checksPerYear} checks`}, before overtime and bonuses.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Bonuses                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

/** When a bonus was paid: each date while there are few, else how many and when. */
function paidText(paid: BonusYear["lines"][number]["paid"]): string {
  if (!paid.length) return "not on a stub here";
  if (paid.length <= 3) return paid.map((p) => dayLabel(p.date)).join(", ");
  return `${paid.length} checks, ${dayLabel(paid[0].date)} to ${dayLabel(paid[paid.length - 1].date)}`;
}

function Bonuses({ years, currency }: { years: BonusYear[]; currency: string }) {
  return (
    <Card className="min-w-0 gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">Bonuses</CardTitle>
        <CardDescription>Bonuses, incentives, commissions and stipends, as your stubs name them.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 px-4">
        {years.map((y) => (
          <div key={y.year}>
            <div className="flex items-baseline justify-between gap-3 border-b border-hairline pb-1.5 text-sm font-medium">
              <span className="num">{y.year}</span>
              <Money cents={y.cents} currency={currency} />
            </div>
            <ul className="divide-y divide-hairline">
              {y.lines.map((l) => (
                <li key={`${l.employer}|${l.label}`} className="flex items-start justify-between gap-3 py-1.5 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate">{l.label}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {paidText(l.paid)}
                      {l.paid.length > 0 && l.elsewhere > 0 && `, and ${formatCents(l.elsewhere, { currency })} not on a stub here`}
                    </span>
                  </span>
                  <Money cents={l.cents} currency={currency} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* One year, line by line                                                                           */
/* ------------------------------------------------------------------------------------------------ */

function YearDetail({ years, currency }: { years: PayYear[]; currency: string }) {
  const [picked, setPicked] = useState(years[0].year);
  const y = years.find((x) => x.year === picked) ?? years[0];
  const share = (c: Cents) => formatBps(percentBps(c, y.earned));
  const pay = y.lines.filter((l) => l.kind !== "notPay");
  const notPay = y.lines.filter((l) => l.kind === "notPay");
  const kinds = [...new Set(pay.map((l) => l.kind))];
  const went = [
    { label: "Taxes", cents: y.taxes },
    { label: "401(k) and retirement", cents: y.retirement },
    { label: "Health, HSA & benefits", cents: y.benefits },
    { label: "Other deductions", cents: y.deductions },
  ].filter((w) => w.cents !== 0);
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-base">What made up {y.year}</CardTitle>
        <CardDescription>Every line of pay on your stubs added up, and where it went.</CardDescription>
        <CardAction>
          <Select value={String(y.year)} onValueChange={(v) => setPicked(Number(v))}>
            <SelectTrigger size="sm" aria-label="Year" className="min-w-24">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {years.map((x) => (
                <SelectItem key={x.year} value={String(x.year)}>
                  {x.year}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-x-8 gap-y-5 px-4 md:grid-cols-2">
        <div className="min-w-0">
          <Heading label="Pay" cents={y.earned} currency={currency} />
          {pay.length === 0 && <p className="py-1.5 text-xs text-muted-foreground">This year&apos;s stubs have no earnings lines here.</p>}
          {kinds.map((kind) => (
            <div key={kind}>
              {kinds.length > 1 && <p className="pt-2 text-xs text-muted-foreground">{PAY_KIND_LABELS[kind]}</p>}
              {pay
                .filter((l) => l.kind === kind)
                .map((l) => (
                  <Line key={l.label} label={l.label} cents={l.cents} share={share(l.cents)} currency={currency} />
                ))}
            </div>
          ))}
          {pay.length > 0 && y.unlisted > 0 && <Line label="Not broken down" cents={y.unlisted} share={share(y.unlisted)} currency={currency} />}
        </div>
        <div className="min-w-0">
          <Heading label="Where it went" cents={y.earned} currency={currency} />
          {went.map((w) => (
            <Line key={w.label} label={w.label} cents={w.cents} share={share(w.cents)} currency={currency} />
          ))}
          <Line label="Take-home" cents={y.takeHome} share={share(y.takeHome)} currency={currency} strong />
          {notPay.length > 0 && (
            <>
              <p className="pt-4 text-xs text-muted-foreground">On your stubs, but not counted as pay</p>
              {notPay.map((l) => (
                <Line key={l.label} label={l.label} cents={l.cents} currency={currency} />
              ))}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Heading({ label, cents, currency }: { label: string; cents: Cents; currency: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-hairline pb-1.5 text-sm font-medium">
      <span>{label}</span>
      <Money cents={cents} currency={currency} />
    </div>
  );
}

function Line({ label, cents, share, currency, strong }: { label: string; cents: Cents; share?: string; currency: string; strong?: boolean }) {
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_auto_3.25rem] items-baseline gap-2 py-1 text-sm", strong && "font-medium")}>
      <span className="truncate">{label}</span>
      <Money cents={cents} currency={currency} />
      <span className="num text-right text-xs font-normal text-muted-foreground">{share}</span>
    </div>
  );
}
