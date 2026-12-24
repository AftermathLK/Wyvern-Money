import { Fragment } from "react";
import { Money } from "@/components/common/money";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { monthTick, type ISOMonth } from "@/lib/dates";
import type { BudgetYear, YearCell } from "@/lib/finance/budget-year";
import type { Cents } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { YearShow } from "./year-show";

const STICKY = "sticky left-0 z-10 bg-card";
/** Opaque tints for the sticky column, so figures scrolling under it never show through. */
const GROUP_BG = "bg-[color-mix(in_oklab,var(--color-muted)_30%,var(--color-card))]";
const FOOT_BG = "bg-[color-mix(in_oklab,var(--color-muted)_50%,var(--color-card))]";

function Figure({ cents, show, currency, future }: { cents: Cents | null; show: YearShow; currency: string; future: boolean }) {
  if (cents === null || (future && show !== "budgeted")) return <span className="text-muted-foreground/50">—</span>;
  if (cents === 0) return <span className="num text-muted-foreground/60">0</span>;
  return <Money cents={cents} currency={currency} hideCents tone={show === "diff" ? "flow" : "plain"} />;
}

const pick = (c: YearCell, show: YearShow): Cents => (show === "budgeted" ? c.budgeted : show === "diff" ? c.diff : c.used);

/**
 * Budget → Year's grid: categories down (in their groups), months across, then year to date. One figure a cell,
 * chosen above. Months after this one have nothing spent yet, so only their budget shows.
 */
export function BudgetYearTable({
  year,
  show,
  currency,
  currentMonth,
}: {
  year: BudgetYear;
  show: YearShow;
  currency: string;
  currentMonth: ISOMonth;
}) {
  const ytdLabel = year.ytdMonths === 0 ? "To date" : year.ytdMonths === 1 ? monthTick(year.months[0]) : `${monthTick(year.months[0])}–${monthTick(year.months[year.ytdMonths - 1])}`;
  const later = (i: number) => i >= year.ytdMonths;
  const future = (m: ISOMonth) => m > currentMonth;

  const line = (cells: YearCell[], ytd: YearCell) => (
    <>
      {cells.map((c, i) => (
        <TableCell key={year.months[i]} className={cn("text-right", later(i) && "opacity-60")}>
          <Figure cents={pick(c, show)} show={show} currency={currency} future={future(year.months[i])} />
        </TableCell>
      ))}
      <TableCell className="border-l border-hairline pr-4 text-right font-medium">
        <Figure cents={pick(ytd, show)} show={show} currency={currency} future={false} />
      </TableCell>
    </>
  );
  const only = (cells: Cents[], ytd: Cents) => (
    <>
      {cells.map((c, i) => (
        <TableCell key={year.months[i]} className={cn("text-right", later(i) && "opacity-60")}>
          <Figure cents={show === "used" ? c : null} show={show} currency={currency} future={future(year.months[i])} />
        </TableCell>
      ))}
      <TableCell className="border-l border-hairline pr-4 text-right">
        <Figure cents={show === "used" ? ytd : null} show={show} currency={currency} future={false} />
      </TableCell>
    </>
  );

  return (
    <div className="overflow-hidden rounded-xl border border-hairline bg-card">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={cn(STICKY, "min-w-36 pl-4 text-xs")}>Category</TableHead>
            {year.months.map((m, i) => (
              <TableHead key={m} className={cn("min-w-18 text-right text-xs", later(i) && "opacity-60")}>
                {monthTick(m)}
              </TableHead>
            ))}
            <TableHead className="min-w-22 border-l border-hairline pr-4 text-right text-xs">{ytdLabel}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {year.groups.map((g) => (
            <Fragment key={g.id}>
              <TableRow className={cn(GROUP_BG, "font-medium hover:bg-muted/30")}>
                <TableCell className={cn(STICKY, GROUP_BG, "pl-4")}>{g.name}</TableCell>
                {line(g.cells, g.ytd)}
              </TableRow>
              {g.rows.map((r) => (
                <TableRow key={r.categoryId}>
                  <TableCell className={cn(STICKY, "max-w-48 truncate pl-7 text-muted-foreground")} title={r.name}>
                    {r.name}
                  </TableCell>
                  {line(r.cells, r.ytd)}
                </TableRow>
              ))}
            </Fragment>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow className="hover:bg-transparent">
            <TableCell className={cn(STICKY, FOOT_BG, "pl-4 font-medium")}>Income</TableCell>
            {line(year.income.cells, year.income.ytd)}
          </TableRow>
          <TableRow className="hover:bg-transparent">
            <TableCell className={cn(STICKY, FOOT_BG, "pl-4 font-medium")}>Spending &amp; savings</TableCell>
            {line(year.expense.cells, year.expense.ytd)}
          </TableRow>
          {(year.outsideSpending.ytd !== 0 || year.outsideSpending.cells.some(Boolean)) && (
            <TableRow className="hover:bg-transparent">
              <TableCell className={cn(STICKY, FOOT_BG, "pl-4 font-normal text-muted-foreground")} title="Uncategorized, or in categories outside this view">
                Not in the budget
              </TableCell>
              {only(year.outsideSpending.cells, year.outsideSpending.ytd)}
            </TableRow>
          )}
        </TableFooter>
      </Table>
    </div>
  );
}
