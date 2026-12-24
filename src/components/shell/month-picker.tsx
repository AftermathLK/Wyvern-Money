"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { setMonthAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { addMonths, formatMonthLabel, type ISOMonth } from "@/lib/dates";
import { cn } from "@/lib/utils";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Global month selector (cookie-backed); allows up to 12 months ahead for planning. */
export function MonthPicker({ month, currentMonth }: { month: ISOMonth; currentMonth: ISOMonth }) {
  const [optimistic, setOptimistic] = useOptimistic(month);
  const [, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number(month.slice(0, 4)));
  const maxMonth = addMonths(currentMonth, 12);

  function go(next: ISOMonth) {
    if (next > maxMonth) return;
    setOpen(false);
    startTransition(async () => {
      setOptimistic(next);
      const res = await callAction(() => setMonthAction(next), NO_ANSWER_READ);
      if (!res.ok) toast.error(res.error);
    });
  }

  return (
    <div className="flex items-center rounded-lg border border-input bg-surface">
      <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => go(addMonths(optimistic, -1))}>
        <ChevronLeft />
      </Button>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) setYear(Number(optimistic.slice(0, 4)));
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="num min-w-0 gap-1.5 px-2 font-medium sm:min-w-32">
            <CalendarDays className="size-3.5 text-muted-foreground max-[399px]:hidden" />
            <span className="hidden sm:inline">{formatMonthLabel(optimistic)}</span>
            <span className="sm:hidden">{formatMonthLabel(optimistic, "short")}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="center" className="w-64">
          <div className="flex items-center justify-between">
            <Button variant="ghost" size="icon-sm" aria-label="Previous year" onClick={() => setYear((y) => y - 1)}>
              <ChevronLeft />
            </Button>
            <span className="num text-sm font-medium">{year}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next year"
              disabled={`${year + 1}-01` > maxMonth}
              onClick={() => setYear((y) => y + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {MONTHS.map((label, i) => {
              const value = `${year}-${String(i + 1).padStart(2, "0")}`;
              const selected = value === optimistic;
              const isCurrent = value === currentMonth;
              return (
                <Button
                  key={value}
                  size="sm"
                  variant={selected ? "default" : "ghost"}
                  disabled={value > maxMonth}
                  onClick={() => go(value)}
                  className={cn(!selected && isCurrent && "text-networth")}
                >
                  {label}
                </Button>
              );
            })}
          </div>
          {optimistic !== currentMonth && (
            <Button variant="outline" size="sm" onClick={() => go(currentMonth)}>
              Jump to this month
            </Button>
          )}
        </PopoverContent>
      </Popover>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Next month"
        disabled={addMonths(optimistic, 1) > maxMonth}
        onClick={() => go(addMonths(optimistic, 1))}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}
