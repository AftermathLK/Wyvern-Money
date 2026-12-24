"use client";

import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { AXIS_TICK, GRID_STROKE, TooltipCard, TooltipRow, axisCents, dayLabel, monthTick } from "@/components/charts/chart-kit";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { undoImportAction } from "@/lib/actions/imports";
import { commitPlanImportAction, previewPlanImportAction, type PlanPreview } from "@/lib/actions/plan-import";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { ImportPageData } from "@/lib/data/imports";
import { formatCents } from "@/lib/money";
import type { LoadedFile } from "./shared";

const PLAN_CLASSES = new Set(["retirement", "investment"]);
const NONE = "__none";

const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

/**
 * A retirement plan's quarterly statements (read in the browser): pick the account, see what its history would be,
 * then import it. Days between statements are priced from each fund's daily closes; quarter ends are the statements'.
 */
export function PlanImport({ files, data, onExit }: { files: LoadedFile[]; data: ImportPageData; onExit: () => void }) {
  const statements = useMemo(() => files.map((f) => f.plan!).filter(Boolean), [files]);
  const accounts = data.accounts.filter((a) => PLAN_CLASSES.has(a.accountClass));
  const retirement = accounts.filter((a) => a.accountClass === "retirement");
  const [accountId, setAccountId] = useState(retirement.length === 1 ? retirement[0].id : "");
  const [follow, setFollow] = useState<Record<string, string | null>>({});
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ batchId: string; days: number; imported: number; from: string | null; to: string | null } | null>(null);
  const [loading, startLoading] = useTransition();
  const [busy, startBusy] = useTransition();
  const sorted = statements.slice().sort((a, b) => a.from.localeCompare(b.from));

  useEffect(() => {
    if (!accountId) return;
    startLoading(async () => {
      const res = await callAction(() => previewPlanImportAction({ accountId, statements, follow }), NO_ANSWER_READ);
      if (res.ok) {
        setPreview(res.data);
        setError(null);
      } else {
        setPreview(null);
        setError(res.error);
      }
    });
  }, [accountId, statements, follow]);

  function commit() {
    startBusy(async () => {
      // The funds followed are the ones this preview shows (its suggestions, then the person's choices).
      const shown = Object.fromEntries(Object.entries(preview?.follow ?? {}).map(([id, c]) => [id, c.symbol]));
      const res = await callAction(() => commitPlanImportAction({ accountId, statements, follow: { ...shown, ...follow }, fileNames: files.map((f) => f.name) }));
      if (!res.ok) return void toast.error(res.error);
      setResult(res.data);
      toast.success("Plan history imported.");
    });
  }

  function undo() {
    if (!result) return;
    startBusy(async () => {
      const res = await callAction(() => undoImportAction({ id: result.batchId }));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Import undone.");
      setResult(null);
    });
  }

  if (result) {
    return (
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-inflow" aria-hidden /> Plan history imported
          </CardTitle>
          <CardDescription>
            <span className="num">{result.days.toLocaleString("en-US")}</span> days of balances and holdings
            {result.from && result.to ? ` from ${dayLabel(result.from, true)} to ${dayLabel(result.to, true)}` : ""}, and{" "}
            <span className="num">{result.imported.toLocaleString("en-US")}</span> contributions, fees and dividends.
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-wrap gap-2">
          <Button size="sm" asChild>
            <Link href="/investments">Open Investments</Link>
          </Button>
          <Button size="sm" variant="outline" onClick={onExit}>
            Import other files
          </Button>
          <Button size="sm" variant="ghost" onClick={undo} disabled={busy} className="ml-auto">
            {busy ? <Spinner /> : <Undo2 />} Undo this import
          </Button>
        </CardFooter>
      </Card>
    );
  }

  const plan = preview?.plan;
  const blocked = !plan || plan.problems.length > 0 || preview.activeImport || (!plan.days && !plan.activity);

  return (
    <div className="grid gap-6">
      <Card className="border-hairline">
        <CardHeader>
          <CardTitle>Retirement plan statements</CardTitle>
          <CardDescription>
            <span className="num">{sorted.length}</span> statement{sorted.length === 1 ? "" : "s"}
            {sorted.length ? `, ${dayLabel(sorted[0].from, true)} to ${dayLabel(sorted.at(-1)!.to, true)}` : ""}
            {sorted[0]?.plan ? ` · ${sorted[0].plan}` : ""}. Each fund&rsquo;s units come from the statements; the days between them are
            priced from its daily closes, and every quarter ends on the statement&rsquo;s own balance.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid max-w-sm gap-1.5">
            <Label htmlFor="plan-account">Account</Label>
            {accounts.length ? (
              <Select value={accountId} onValueChange={(v) => (setAccountId(v), setFollow({}), setPreview(null))}>
                <SelectTrigger id="plan-account">
                  <SelectValue placeholder="Choose the plan's account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm text-muted-foreground">You have no retirement or investment account you can edit. Add one on Accounts first.</p>
            )}
          </div>
          {loading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> Fetching each fund&rsquo;s daily prices…
            </p>
          )}
          {error && <Problems items={[error]} />}
          {preview && plan && <PlanSummary preview={preview} follow={follow} setFollow={setFollow} disabled={loading} />}
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onExit} disabled={busy}>
            <ArrowLeft /> Back
          </Button>
          <Button size="sm" className="ml-auto" onClick={commit} disabled={busy || loading || blocked}>
            {busy && <Spinner />} Import history
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function Problems({ items }: { items: string[] }) {
  return (
    <div className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <ul className="grid gap-1">
        {items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  );
}

function PlanSummary({
  preview,
  follow,
  setFollow,
  disabled,
}: {
  preview: PlanPreview;
  follow: Record<string, string | null>;
  setFollow: (f: Record<string, string | null>) => void;
  disabled: boolean;
}) {
  const { plan, names } = preview;
  const name = (id: string) => names[id] ?? id;
  return (
    <div className="grid gap-5">
      {plan.problems.length > 0 && <Problems items={plan.problems} />}
      {preview.activeImport && (
        <Problems items={["This account already has history from plan statements. Undo that import (Settings → Data) first, then import every statement again together."]} />
      )}
      {plan.series.length > 1 && <PlanChart series={plan.series} />}

      <ul className="grid gap-1.5 text-sm">
        {plan.from && plan.to && (
          <li>
            Daily balances and holdings from {dayLabel(plan.from, true)} to {dayLabel(plan.to, true)}: <span className="num">{plan.days.toLocaleString("en-US")}</span> days, of
            which <span className="num">{plan.statementDays}</span> are the statements&rsquo; own balances.
          </li>
        )}
        <li>
          <span className="num">{plan.activity.toLocaleString("en-US")}</span> contributions, fees, credits and dividends added as transactions
          {preview.activityFrom ? ` (those before ${dayLabel(preview.activityFrom, true)})` : ""}.
          {plan.activityCovered > 0 && (
            <>
              {" "}
              <span className="num">{plan.activityCovered.toLocaleString("en-US")}</span> later ones are already in the account&rsquo;s own activity.
            </>
          )}
        </li>
        {preview.ownFrom && <li className="text-muted-foreground">From {dayLabel(preview.ownFrom, true)} on, the account&rsquo;s own history stays as it is.</li>}
        {plan.carried && (
          <li className="text-muted-foreground">
            {dayLabel(plan.carried.from, true)} to {dayLabel(plan.carried.to, true)} come after the last statement: they hold its units at each day&rsquo;s
            prices, without the contributions since. Its next statement makes them exact (undo this import, then import every statement again).
          </li>
        )}
        {plan.notes.map((n) => (
          <li key={n} className="text-muted-foreground">
            {n}
          </li>
        ))}
      </ul>

      <div className="grid gap-2">
        <h3 className="text-sm font-medium">Funds and their prices</h3>
        <div className="@container overflow-x-auto rounded-lg border border-hairline">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Fund</TableHead>
                <TableHead className="hidden @2xl:table-cell">Held</TableHead>
                <TableHead>Daily prices</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plan.funds.map((f) => {
                const choice = preview.follow[f.id];
                return (
                  <TableRow key={f.id}>
                    <TableCell className="max-w-64">
                      <div className="truncate font-medium">{f.name}</div>
                      <div className="text-xs text-muted-foreground">{f.ticker ?? "No ticker"}</div>
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground @2xl:table-cell">
                      {dayLabel(f.from, true)} – {dayLabel(f.to, true)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {choice ? (
                        <div className="grid gap-1">
                          <Select
                            value={(f.id in follow ? follow[f.id] : choice.symbol) ?? NONE}
                            onValueChange={(v) => setFollow({ ...follow, [f.id]: v === NONE ? null : v })}
                            disabled={disabled}
                          >
                            <SelectTrigger className="h-8 w-64 max-w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {choice.candidates.map((c) => (
                                <SelectItem key={c.symbol} value={c.symbol} disabled={c.fitBps === null}>
                                  Follow {c.symbol}
                                  {c.fitBps !== null ? ` (within ${pct(c.fitBps)})` : " (no prices)"}
                                </SelectItem>
                              ))}
                              <SelectItem value={NONE}>Printed prices only</SelectItem>
                            </SelectContent>
                          </Select>
                          <span className="text-xs text-muted-foreground">
                            {f.reference
                              ? `A listed class of the same fund, scaled to the ${f.printed} prices the statements print.`
                              : `The ${f.printed} printed prices, joined by straight lines.`}
                          </span>
                        </div>
                      ) : f.reference ? (
                        <span>
                          {f.reference}&rsquo;s closes
                          {f.fitBps !== null && f.fitBps > 0 && <span className="text-muted-foreground"> · within {pct(f.fitBps)} of the printed prices</span>}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">The {f.printed} printed prices, joined by straight lines</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>

      {(plan.exchanges.length > 0 || plan.splits.length > 0) && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Changes the statements don&rsquo;t list by day</h3>
          <ul className="grid gap-2 text-sm">
            {plan.exchanges.map((e) => {
              const out = e.legs.filter((l) => l.cents < 0);
              const into = e.legs.filter((l) => l.cents > 0);
              return (
                <li key={e.date + out.map((l) => l.fund).join()} className="grid gap-0.5">
                  <span>
                    <span className="font-medium">{dayLabel(e.date, true)}</span>: {out.map((l) => name(l.fund)).join(", ")}{" "}
                    <ArrowRight className="inline size-3.5 text-muted-foreground" aria-label="into" /> {into.map((l) => name(l.fund)).join(", ")},{" "}
                    <Money cents={into.reduce((s, l) => s + l.cents, 0)} />
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {e.how === "price"
                      ? "Dated by its prices: that day's prices turn the units moved into the dollars the statement shows."
                      : e.how === "closest"
                        ? "No day's prices quite explain it; this is the closest."
                        : "No day fits; shown on the quarter's last day."}
                  </span>
                </li>
              );
            })}
            {plan.splits.map((s) => (
              <li key={s.date + s.fund}>
                <span className="font-medium">{dayLabel(s.date, true)}</span>: {name(s.fund)} split {s.numerator}-for-{s.denominator}.
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-2">
        <h3 className="text-sm font-medium">Statements</h3>
        <div className="@container overflow-x-auto rounded-lg border border-hairline">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead className="hidden text-right @2xl:table-cell">Beginning</TableHead>
                <TableHead className="text-right">Contributions</TableHead>
                <TableHead className="hidden text-right @2xl:table-cell">Fees &amp; credits</TableHead>
                <TableHead className="hidden text-right @2xl:table-cell">Gain or loss</TableHead>
                <TableHead className="text-right">Ending</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.statements.map((s) => (
                <TableRow key={s.from}>
                  <TableCell className="whitespace-nowrap">
                    {dayLabel(s.from, true)} – {dayLabel(s.to, true)}
                    {s.problems.length > 0 && <AlertTriangle className="ml-1.5 inline size-3.5 text-destructive" aria-label="Doesn't add up" />}
                  </TableCell>
                  <TableCell className="hidden text-right @2xl:table-cell">
                    <Money cents={s.beginningCents} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Money cents={s.contributionsCents} />
                  </TableCell>
                  <TableCell className="hidden text-right @2xl:table-cell">
                    <Money cents={s.feesCents} />
                  </TableCell>
                  <TableCell className="hidden text-right @2xl:table-cell">
                    <Money cents={s.gainCents} tone="flow" />
                  </TableCell>
                  <TableCell className="text-right font-medium">
                    <Money cents={s.endingCents} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

function PlanChart({ series }: { series: [string, number, 0 | 1][] }) {
  const gid = useId().replace(/:/g, "");
  const data = series.map(([date, cents, statement]) => ({ date, cents, statement }));
  return (
    <div className="grid gap-1">
      <h3 className="text-sm font-medium">Balance, as it will be filled in</h3>
      <div className="h-52">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 600, height: 208 }}>
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={`plan-${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--networth)" stopOpacity={0.22} />
                <stop offset="100%" stopColor="var(--networth)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={40} tickFormatter={(d: string) => monthTick(d.slice(0, 7), true)} />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} domain={[0, "auto"]} tickFormatter={(v: number) => axisCents(v)} />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                if (!active || !p) return null;
                return (
                  <TooltipCard title={dayLabel(p.date, true)}>
                    <TooltipRow color="var(--networth)" label={p.statement ? "Statement balance" : "Priced"} value={formatCents(p.cents)} strong />
                  </TooltipCard>
                );
              }}
            />
            <Area
              type="monotone"
              dataKey="cents"
              stroke="var(--networth)"
              strokeWidth={2}
              fill={`url(#plan-${gid})`}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
