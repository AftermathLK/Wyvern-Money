"use client";

import { AlertCircle, CheckCircle2, Circle, Clock } from "lucide-react";
import { dayLabel } from "@/lib/dates";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { CalendarEntry } from "@/lib/data/recurring";
import { addDays, daysInMonth, formatMonthLabel } from "@/lib/dates";
import type { OccurrenceStatus } from "@/lib/finance/recurring";
import { formatCents, sumCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MAX_PER_CELL = 3;

export const STATUS_META: Record<OccurrenceStatus, { label: string; icon: typeof Circle; className: string }> = {
  paid: { label: "Paid", icon: CheckCircle2, className: "text-inflow" },
  due_today: { label: "Due today", icon: Clock, className: "text-warning" },
  overdue: { label: "Not seen yet", icon: AlertCircle, className: "text-outflow" },
  upcoming: { label: "Upcoming", icon: Circle, className: "text-muted-foreground" },
};

function EntryChip({ e, currency }: { e: CalendarEntry; currency: string }) {
  const S = STATUS_META[e.status];
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] leading-tight",
        e.status === "paid" ? "bg-inflow-muted/60" : e.status === "overdue" ? "bg-outflow-muted" : e.status === "due_today" ? "bg-warning-muted" : "bg-muted/60",
      )}
      title={`${e.name} · ${formatCents(e.amountCents, { currency })} · ${S.label}`}
    >
      <S.icon className={cn("size-3 shrink-0", S.className)} aria-label={S.label} />
      <span className="min-w-0 flex-1 truncate">{e.name}</span>
      <span className="num hidden shrink-0 text-muted-foreground @4xl:inline">{formatCents(Math.abs(e.amountCents), { currency, hideCents: true })}</span>
    </div>
  );
}

function EntryRow({ e, currency }: { e: CalendarEntry; currency: string }) {
  const S = STATUS_META[e.status];
  return (
    <li className="flex items-center gap-2 py-1.5 text-sm">
      <S.icon className={cn("size-4 shrink-0", S.className)} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{e.name}</span>
      <span className={cn("text-xs", S.className)}>
        {S.label}
        {e.status === "paid" && e.paidDate && e.paidDate !== e.date && ` ${dayLabel(e.paidDate)}`}
      </span>
      <span className={cn("num w-20 text-right", e.amountCents > 0 && "text-inflow")}>
        {formatCents(e.status === "paid" && e.paidAmountCents !== null ? e.paidAmountCents : e.amountCents, { currency })}
      </span>
    </li>
  );
}

/** Month grid of bill due dates with paid / upcoming / not-seen status; an agenda list on narrow widths. */
export function BillCalendar({ month, today, entries, currency }: { month: string; today: string; entries: CalendarEntry[]; currency: string }) {
  const first = `${month}-01`;
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const days = daysInMonth(month);
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => addDays(first, i))];
  while (cells.length % 7) cells.push(null);
  const byDate = new Map<string, CalendarEntry[]>();
  for (const e of entries) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  const bills = entries.filter((e) => e.amountCents < 0);
  const home = (list: CalendarEntry[]) => list.filter((e) => !e.otherCurrency); // added up: the household's currency only
  const paid = bills.filter((e) => e.status === "paid");
  const unpaid = bills.filter((e) => e.status !== "paid");

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Bill calendar</CardTitle>
        <CardDescription>
          {formatMonthLabel(month)} · <span className="num">{paid.length}</span> paid (
          <span className="num">{formatCents(-sumCents(home(paid).map((e) => e.paidAmountCents ?? e.amountCents)), { currency, hideCents: true })}</span>) ·{" "}
          <span className="num">{unpaid.length}</span> to go (
          <span className="num">{formatCents(-sumCents(home(unpaid).map((e) => e.amountCents)), { currency, hideCents: true })}</span>)
        </CardDescription>
      </CardHeader>
      <CardContent className="@container">
        <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {(["paid", "due_today", "overdue", "upcoming"] as const).map((s) => {
            const S = STATUS_META[s];
            return (
              <span key={s} className="inline-flex items-center gap-1">
                <S.icon className={cn("size-3", S.className)} aria-hidden /> {S.label}
              </span>
            );
          })}
        </div>

        {/* Agenda list for narrow containers */}
        <div className="@2xl:hidden">
          {entries.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No recurring items this month.</p>
          ) : (
            <ul className="divide-y divide-hairline">
              {[...byDate.entries()].map(([date, list]) => (
                <li key={date} className="py-1">
                  <div className={cn("text-xs font-medium text-muted-foreground", date === today && "text-foreground")}>
                    {dayLabel(date)}
                    {date === today && " · today"}
                  </div>
                  <ul>
                    {list.map((e) => (
                      <EntryRow key={`${e.seriesId}-${e.date}`} e={e} currency={e.otherCurrency ?? currency} />
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Month grid */}
        <div className="hidden @2xl:block">
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-hairline bg-hairline">
            {WEEKDAYS.map((d) => (
              <div key={d} className="bg-card px-2 py-1.5 text-center text-[11px] font-medium text-muted-foreground">
                {d}
              </div>
            ))}
            {cells.map((date, i) => {
              if (!date) return <div key={`pad-${i}`} className="min-h-24 bg-muted/20" />;
              const list = byDate.get(date) ?? [];
              const isToday = date === today;
              const shown = list.slice(0, MAX_PER_CELL);
              const more = list.length - shown.length;
              return (
                <div key={date} className={cn("min-h-24 bg-card p-1.5", date < today && "bg-card/60")}>
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={cn(
                        "num grid size-6 place-items-center rounded-full text-xs",
                        isToday ? "bg-primary font-semibold text-primary-foreground" : "text-muted-foreground",
                      )}
                    >
                      {Number(date.slice(8, 10))}
                    </span>
                    {list.length > 0 && (
                      <span className="num text-[10px] text-muted-foreground">
                        {formatCents(-sumCents(home(list).filter((e) => e.amountCents < 0).map((e) => e.amountCents)), { currency, hideCents: true })}
                      </span>
                    )}
                  </div>
                  <div className="grid gap-0.5">
                    {shown.map((e) => (
                      <EntryChip key={`${e.seriesId}-${e.date}`} e={e} currency={e.otherCurrency ?? currency} />
                    ))}
                    {more > 0 && (
                      <Popover>
                        <PopoverTrigger className="rounded px-1 text-left text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
                          +{more} more
                        </PopoverTrigger>
                        <PopoverContent className="w-72" align="start">
                          <div className="mb-1 text-xs font-medium text-muted-foreground">{dayLabel(date, true)}</div>
                          <ul className="divide-y divide-hairline">
                            {list.map((e) => (
                              <EntryRow key={`${e.seriesId}-${e.date}`} e={e} currency={e.otherCurrency ?? currency} />
                            ))}
                          </ul>
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
