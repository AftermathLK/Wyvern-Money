import { Money } from "@/components/common/money";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMonthLabel } from "@/lib/dates";
import type { CashFlowFigures, CashFlowReport } from "@/lib/finance/reports";
import { formatBps } from "@/lib/money";
import { cn } from "@/lib/utils";

const WIDE = "hidden @2xl:table-cell";

function Rate({ bps }: { bps: number | null }) {
  return <span className={cn("num", bps !== null && bps < 0 && "text-outflow")}>{bps === null ? "—" : formatBps(bps)}</span>;
}

function Cells({ f, currency, savings }: { f: CashFlowFigures; currency: string; savings: boolean }) {
  return (
    <>
      <TableCell className="text-right">
        <Money cents={f.incomeCents} currency={currency} />
      </TableCell>
      <TableCell className="text-right">
        <Money cents={f.expenseCents} currency={currency} />
      </TableCell>
      {savings && (
        <TableCell className={cn("text-right", WIDE)}>
          <Money cents={f.savingsCents} currency={currency} />
        </TableCell>
      )}
      <TableCell className="text-right">
        <Money cents={f.netCents} currency={currency} tone="flow" />
      </TableCell>
      <TableCell className="pr-4 text-right">
        <Rate bps={f.savingsRateBps} />
      </TableCell>
    </>
  );
}

/** The chart's numbers, newest month first, with the period's total and monthly average. */
export function CashFlowTable({ report, currency }: { report: CashFlowReport; currency: string }) {
  // "Set aside" only when something was: savings categories are optional.
  const savings = report.rows.some((r) => r.savingsCents !== 0);
  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <div className="px-4 py-3">
        <h2 className="text-base font-semibold">By month</h2>
      </div>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-4 text-xs">Month</TableHead>
            <TableHead className="text-right text-xs">Income</TableHead>
            <TableHead className="text-right text-xs">Spending</TableHead>
            {savings && <TableHead className={cn("text-right text-xs", WIDE)}>Set aside</TableHead>}
            <TableHead className="text-right text-xs">Net</TableHead>
            <TableHead className="pr-4 text-right text-xs">Savings rate</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...report.rows].reverse().map((r) => (
            <TableRow key={r.month}>
              <TableCell className="pl-4">
                {formatMonthLabel(r.month, "short")}
                {r.partial && <span className="ml-1.5 text-xs text-muted-foreground">so far</span>}
              </TableCell>
              <Cells f={r} currency={currency} savings={savings} />
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell className="pl-4 font-medium">Total</TableCell>
            <Cells f={report.total} currency={currency} savings={savings} />
          </TableRow>
          {report.average && (
            <TableRow>
              <TableCell className="pl-4 font-medium">
                Monthly average
                {report.rows.some((r) => r.partial) && <div className="text-xs font-normal text-muted-foreground">full months only</div>}
              </TableCell>
              <Cells f={report.average} currency={currency} savings={savings} />
            </TableRow>
          )}
        </TableFooter>
      </Table>
    </div>
  );
}
