"use client";

import { ArrowLeft, CircleCheck, Lock } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { lockStatementAction } from "@/lib/actions/statements";
import { callAction } from "@/lib/call-action";
import type { ReconcileData, ReconcileRow } from "@/lib/data/statements";
import { dayLabel } from "@/lib/dates";
import { difference, MAX_STATEMENT_ROWS, printedToStored, rowPlace, storedToPrinted } from "@/lib/finance/reconcile";
import { centsToDecimalString, parseMoneyToCents, sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

const SECTIONS = [
  { place: "in", title: "In the period", note: null },
  { place: "before", title: "Earlier, not in a locked statement", note: "A card statement may list a purchase on the day it was made, before its period." },
  { place: "after", title: "After the closing date", note: "Posted late: tick one only if the statement lists it." },
] as const;

/**
 * Tick off a statement's transactions until opening + ticked = closing, then lock them. The period is in the address
 * (the server loads its rows); the balances and ticks live here.
 */
export function ReconcileView({ data }: { data: ReconcileData }) {
  const router = useRouter();
  const pathname = usePathname();
  const [navigating, startNavigation] = useTransition();
  const [locking, startLock] = useTransition();
  const { account } = data;
  const owed = account.accountClass === "credit_card";
  const printed = (cents: number) => storedToPrinted(cents, account.accountClass);

  const periodKey = `${data.periodStart}|${data.closingDate}|${data.batchId ?? ""}`;
  const [ticks, setTicks] = useState({ key: periodKey, ids: new Set(data.ticked) });
  // New rows for a new period: start again from what the server ticks.
  const ticked = ticks.key === periodKey ? ticks.ids : new Set(data.ticked);
  if (ticks.key !== periodKey) setTicks({ key: periodKey, ids: ticked });

  const [startText, setStartText] = useState(data.periodStart);
  const [closingDateText, setClosingDateText] = useState(data.closingDate);
  const [openingText, setOpeningText] = useState(data.openingCents !== null ? centsToDecimalString(printed(data.openingCents)) : "");
  const [closingText, setClosingText] = useState(data.closingCents !== null ? centsToDecimalString(printed(data.closingCents)) : "");

  const openingFixed = data.openingCents !== null;
  const closingFixed = data.closingCents !== null;
  const typedOpening = openingFixed ? null : parseMoneyToCents(openingText);
  const typedClosing = closingFixed ? null : parseMoneyToCents(closingText);
  const openingCents = data.openingCents ?? (typedOpening === null ? null : printedToStored(typedOpening, account.accountClass));
  const closingCents = data.closingCents ?? (typedClosing === null ? null : printedToStored(typedClosing, account.accountClass));

  const byPlace = useMemo(() => {
    const out = { before: [] as ReconcileRow[], in: [] as ReconcileRow[], after: [] as ReconcileRow[] };
    for (const r of data.rows) out[rowPlace(r.date, data.periodStart, data.closingDate)].push(r);
    return out;
  }, [data.rows, data.periodStart, data.closingDate]);

  const tickedRows = data.rows.filter((r) => ticked.has(r.id));
  const tickedCents = sumCents(tickedRows.map((r) => r.amountCents));
  const off = openingCents !== null && closingCents !== null ? difference(openingCents, closingCents, tickedRows.map((r) => r.amountCents)) : null;
  const canLock = account.editable && !data.problem && off === 0 && !navigating && !locking && startText === data.periodStart && closingDateText === data.closingDate;

  function go(start: string, closing: string) {
    if (!ISO_RE.test(start) || !ISO_RE.test(closing)) return;
    if (start === data.periodStart && closing === data.closingDate) return;
    const q = new URLSearchParams({ account: account.id, start, closing });
    startNavigation(() => router.replace(`${pathname}?${q.toString()}`, { scroll: false }));
  }

  function toggle(ids: string[], on: boolean) {
    const next = new Set(ticked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setTicks({ key: periodKey, ids: next });
  }

  function lock() {
    if (!canLock) return;
    startLock(async () => {
      const res = await callAction(() => lockStatementAction({
        accountId: account.id,
        periodStart: data.periodStart,
        closingDate: data.closingDate,
        opening: openingText.trim() || null,
        closing: closingText.trim(),
        transactionIds: [...ticked].filter((id) => data.rows.some((r) => r.id === id)),
        batchId: data.batchId,
      }));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`Locked: ${res.data.rows} transaction${res.data.rows === 1 ? "" : "s"}.`);
      router.push("/accounts/statements");
    });
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
      <div className="grid gap-4 lg:sticky lg:top-20">
        <Card className="gap-3">
          <CardHeader>
            <CardTitle className="truncate">{account.name}</CardTitle>
            <CardDescription>
              {data.batchId ? "From its PDF statement: " : ""}
              {[account.institution, account.mask && `··${account.mask}`].filter(Boolean).join(" ") || "Enter what the statement prints."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="rec-start">Period starts</Label>
                <Input
                  id="rec-start"
                  type="date"
                  className="num"
                  value={startText}
                  max={data.today}
                  disabled={!!data.previous || !!data.batchId}
                  onChange={(e) => setStartText(e.target.value)}
                  onBlur={() => go(startText, closingDateText)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rec-closing-date">Closing date</Label>
                <Input
                  id="rec-closing-date"
                  type="date"
                  className="num"
                  value={closingDateText}
                  max={data.today}
                  disabled={!!data.batchId}
                  onChange={(e) => setClosingDateText(e.target.value)}
                  onBlur={() => go(startText, closingDateText)}
                />
              </div>
            </div>
            {data.previous && (
              <p className="-mt-1 text-xs text-muted-foreground">
                It starts the day after the statement closing {dayLabel(data.previous.closingDate, true)}, at its closing balance.
              </p>
            )}
            {(startText !== data.periodStart || closingDateText !== data.closingDate) && !navigating && (
              <Button size="sm" variant="outline" onClick={() => go(startText, closingDateText)}>
                Show these dates
              </Button>
            )}
            {data.problem && <p className="text-xs text-destructive">{data.problem}</p>}
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="rec-opening">{owed ? "Owed at the start" : "Opening balance"}</Label>
                <Input
                  id="rec-opening"
                  inputMode="decimal"
                  autoComplete="off"
                  className="num"
                  placeholder="0.00"
                  value={openingText}
                  disabled={openingFixed}
                  onChange={(e) => setOpeningText(e.target.value)}
                  aria-invalid={!openingFixed && openingText.trim() !== "" && typedOpening === null ? true : undefined}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rec-closing">{owed ? "Owed at closing" : "Closing balance"}</Label>
                <Input
                  id="rec-closing"
                  inputMode="decimal"
                  autoComplete="off"
                  className="num"
                  placeholder="0.00"
                  value={closingText}
                  disabled={closingFixed}
                  onChange={(e) => setClosingText(e.target.value)}
                  aria-invalid={!closingFixed && closingText.trim() !== "" && typedClosing === null ? true : undefined}
                />
              </div>
            </div>
            {owed && <p className="-mt-1 text-xs text-muted-foreground">As the statement prints it: what&apos;s owed is positive, a credit balance negative.</p>}

            <dl className="grid gap-1 border-t border-hairline pt-3 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Ticked ({tickedRows.length})</dt>
                <dd>
                  <Money cents={printed(tickedCents)} currency={account.currency} signDisplay="exceptZero" />
                </dd>
              </div>
              {openingCents !== null && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Works out to</dt>
                  <dd>
                    <Money cents={printed(openingCents + tickedCents)} currency={account.currency} />
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 pt-1 font-semibold">
                <dt>Difference</dt>
                <dd className={cn("flex items-center gap-1.5", off === 0 && "text-inflow")}>
                  {off === 0 && <CircleCheck className="size-4" aria-hidden />}
                  {off === null ? <span className="font-normal text-muted-foreground">enter both balances</span> : <Money cents={Math.abs(off)} currency={account.currency} />}
                </dd>
              </div>
            </dl>
            {!account.editable && <p className="text-xs text-muted-foreground">You can see this account but not lock its statements.</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={lock} disabled={!canLock}>
                {locking ? <Spinner /> : <Lock />} Lock statement
              </Button>
              <Button asChild variant="ghost">
                <Link href="/accounts/statements">
                  <ArrowLeft /> Statements
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className={cn("grid min-w-0 gap-4", navigating && "opacity-60")} aria-busy={navigating}>
        {data.truncated && (
          <p className="text-sm text-muted-foreground">Only the first {MAX_STATEMENT_ROWS.toLocaleString("en-US")} transactions are shown: pick a shorter period.</p>
        )}
        {SECTIONS.map((s) => {
          const rows = byPlace[s.place];
          if (!rows.length && s.place !== "in") return null;
          const tickable = rows.filter((r) => !r.pending).map((r) => r.id);
          const all = tickable.length > 0 && tickable.every((id) => ticked.has(id));
          return (
            <section key={s.place} className="overflow-hidden rounded-xl border border-hairline bg-card">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-4 py-2.5">
                <div className="min-w-0">
                  <h2 className="text-sm font-medium">
                    {s.title} <span className="num text-muted-foreground">({rows.length})</span>
                  </h2>
                  {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
                </div>
                {tickable.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => toggle(tickable, !all)}>
                    {all ? "Untick all" : "Tick all"}
                  </Button>
                )}
              </header>
              {rows.length === 0 ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">No transactions dated in this period that aren&apos;t in a locked statement.</p>
              ) : (
                <ul className="divide-y divide-hairline">
                  {rows.map((r) => {
                    const id = `rec-${r.id}`;
                    return (
                      <li key={r.id} className={cn("flex items-center gap-3 px-4 py-2", ticked.has(r.id) && "bg-muted/30")}>
                        <Checkbox
                          id={id}
                          checked={ticked.has(r.id)}
                          disabled={r.pending}
                          onCheckedChange={(v) => toggle([r.id], v === true)}
                          aria-label={`${r.payee}, ${dayLabel(r.date)}`}
                        />
                        <label htmlFor={id} className={cn("grid min-w-0 flex-1 gap-0.5", !r.pending && "cursor-pointer")}>
                          <span className="truncate text-sm">{r.payee}</span>
                          <span className="truncate text-xs text-muted-foreground">
                            {dayLabel(r.date, true)}
                            {r.pending && " · pending: it can be ticked once it posts"}
                            {data.batchId && r.batchId === data.batchId && " · on this PDF statement"}
                            {r.pdfClosing && r.batchId !== data.batchId && ` · on the PDF statement closing ${dayLabel(r.pdfClosing, true)}`}
                          </span>
                        </label>
                        <Money cents={r.amountCents} currency={account.currency} tone="flow" className="text-sm" />
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
