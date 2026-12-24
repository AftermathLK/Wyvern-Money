"use client";

import { Check, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import type { CoverageAccountView } from "@/lib/data/coverage";
import { formatMonthLabel, monthTick, type ISOMonth } from "@/lib/dates";
import type { CoverageCell } from "@/lib/finance/coverage";
import { cn } from "@/lib/utils";
import { describeCell, describeIssue, issueInMonth, ORIGIN_FILL, ORIGIN_LABELS } from "./coverage-text";
import { ShowTransactionsButton } from "./show-transactions-button";

export interface CoverageGroup {
  key: string;
  label: string;
  accounts: (CoverageAccountView & { freshnessText: string; stale: boolean })[];
}

const ISSUE_WORD = { break: "balances don't add up", negative: "balance below zero", gap: "no transactions" } as const;

function cellLabel(account: string, cell: CoverageCell): string {
  const parts = [`${account}, ${formatMonthLabel(cell.month)}`, ...describeCell(cell)];
  if (cell.issue) parts.push(`Needs a look: ${ISSUE_WORD[cell.issue]}.`);
  return parts.join(" ");
}

/**
 * Accounts × months. Pointing at a month previews it below the grid; a click, tap or the arrow keys
 * keep one there, so moving the pointer down to its button doesn't swap it for the months on the way.
 */
export function CoverageGrid({ months, groups, currentMonth }: { months: ISOMonth[]; groups: CoverageGroup[]; currentMonth: ISOMonth }) {
  const rows = groups.flatMap((g) => g.accounts);
  const [sel, setSel] = useState<{ row: number; col: number } | null>(null);
  const [hover, setHover] = useState<{ row: number; col: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  // Roving focus: one cell is in the tab order, arrows move between cells.
  const focusRow = sel?.row ?? 0;
  const focusCol = sel?.col ?? months.length - 1;

  function move(row: number, col: number) {
    const r = Math.max(0, Math.min(rows.length - 1, row));
    const c = Math.max(0, Math.min(months.length - 1, col));
    setSel({ row: r, col: c });
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-cell="${r}:${c}"]`)?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const delta: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      move(focusRow, e.key === "Home" ? 0 : months.length - 1);
    } else if (delta[e.key]) {
      e.preventDefault();
      move(focusRow + delta[e.key][0], focusCol + delta[e.key][1]);
    }
  }

  const shown = hover ?? sel;
  const selected = shown ? { account: rows[shown.row], cell: rows[shown.row]?.cells[shown.col] } : null;
  // Squares up to 2.25rem wide: a short history stays compact instead of stretching into bars.
  const columns = `minmax(8.5rem, 13rem) repeat(${months.length}, minmax(1.375rem, 2.25rem))`;
  const offsets = groups.map((_, i) => groups.slice(0, i).reduce((n, g) => n + g.accounts.length, 0));

  return (
    <div>
      <div className="overflow-x-auto pb-2">
        <div
          ref={gridRef}
          role="grid"
          aria-label="Data coverage by account and month"
          onKeyDown={onKeyDown}
          onMouseLeave={() => setHover(null)}
          className="grid gap-x-0.5 gap-y-1"
          style={{ gridTemplateColumns: columns, minWidth: `calc(8.5rem + ${months.length} * 1.5rem)` }}
        >
          <div role="row" className="contents">
            <div role="columnheader" className="sticky left-0 z-10 bg-card" />
            {months.map((m, i) => (
              <div
                key={m}
                role="columnheader"
                aria-label={formatMonthLabel(m)}
                className={cn("flex flex-col items-center text-[0.6875rem] leading-tight text-muted-foreground", m === currentMonth && "font-medium text-foreground")}
              >
                <span className="num h-3.5">{i === 0 || m.endsWith("-01") ? `’${m.slice(2, 4)}` : ""}</span>
                <span>{monthTick(m).charAt(0)}</span>
              </div>
            ))}
          </div>

          {groups.map((g, gi) => (
            <div key={g.key} role="rowgroup" className="contents">
              <div role="row" className="contents">
                <div
                  role="rowheader"
                  className="sticky left-0 z-10 col-span-full bg-card pt-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
                >
                  {g.label}
                </div>
              </div>
              {g.accounts.map((a, ai) => {
                const r = offsets[gi] + ai;
                return (
                  <div key={a.id} role="row" className="contents">
                    <div role="rowheader" className="sticky left-0 z-10 min-w-0 bg-card pr-2">
                      <div className="truncate text-sm leading-tight" title={a.name}>
                        {a.name}
                        {a.mask && <span className="text-muted-foreground"> ··{a.mask}</span>}
                      </div>
                      <div className="flex items-center gap-1 truncate text-xs leading-tight text-muted-foreground">
                        {a.stale && <TriangleAlert className="size-3 shrink-0 text-warning" aria-label="Needs a look:" />}
                        <span className="truncate">{a.freshnessText}</span>
                      </div>
                    </div>
                    {a.cells.map((cell, c) => {
                      const fill = cell.kind === "empty" || cell.kind === "before" ? undefined : ORIGIN_FILL[cell.kind];
                      const verified = cell.checkableDays > 0 && cell.verifiedDays >= cell.checkableDays;
                      const isSel = sel?.row === r && sel?.col === c;
                      return (
                        <div key={cell.month} role="gridcell" className="flex items-center">
                          <button
                            type="button"
                            data-cell={`${r}:${c}`}
                            tabIndex={r === focusRow && c === focusCol ? 0 : -1}
                            aria-label={cellLabel(a.name, cell)}
                            aria-pressed={isSel}
                            onMouseEnter={() => setHover({ row: r, col: c })}
                            onFocus={() => setSel({ row: r, col: c })}
                            onClick={() => setSel({ row: r, col: c })}
                            className={cn(
                              "relative flex h-7 w-full items-center justify-center rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              cell.kind === "empty" && "border border-dashed border-muted-foreground/50",
                              cell.kind === "before" && "after:h-px after:w-2 after:bg-muted-foreground/25",
                              isSel ? "ring-2 ring-foreground" : "hover:ring-2 hover:ring-foreground/40",
                            )}
                            style={fill ? { backgroundColor: fill } : undefined}
                          >
                            {(cell.issue || verified) && (
                              <span className="flex size-3.5 items-center justify-center rounded-full bg-background text-foreground shadow-xs">
                                {cell.issue ? <TriangleAlert className="size-2.5" strokeWidth={2.5} /> : <Check className="size-2.5" strokeWidth={3} />}
                              </span>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div aria-live="polite" className="mt-3 min-h-20 rounded-lg border border-hairline bg-muted/30 px-3 py-2.5 text-sm">
        {selected?.account && selected.cell ? (
          <CellDetail account={selected.account} cell={selected.cell} />
        ) : (
          <p className="text-muted-foreground">Point at a month to see where its data came from; click or tap to keep it here.</p>
        )}
      </div>

      <Legend />
    </div>
  );
}

function CellDetail({ account, cell }: { account: CoverageAccountView; cell: CoverageCell }) {
  const total = cell.counts.synced + cell.counts.statement + cell.counts.csv + cell.counts.manual + cell.counts.email;
  const issues = account.issues.filter((i) => issueInMonth(i, cell.month)).map((i) => describeIssue(i, account.currency));
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium">
          {account.name} · {formatMonthLabel(cell.month)}
        </p>
        {describeCell(cell).map((l) => (
          <p key={l} className="text-muted-foreground">
            {l}
          </p>
        ))}
        {issues.map((i) => (
          <p key={i.title} className="flex gap-1.5">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <span>{i.title}.</span>
          </p>
        ))}
      </div>
      {(total > 0 || issues.length > 0) && (
        <div className="shrink-0">
          <ShowTransactionsButton accountId={account.id} month={cell.month} />
        </div>
      )}
    </div>
  );
}

function Legend() {
  const swatch = (fill: string | undefined, label: string, extra?: string) => (
    <li key={label} className="flex items-center gap-1.5">
      <span className={cn("inline-block h-3.5 w-4 rounded-[3px]", extra)} style={fill ? { backgroundColor: fill } : undefined} aria-hidden />
      {label}
    </li>
  );
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground" aria-label="Legend">
      {(Object.keys(ORIGIN_LABELS) as (keyof typeof ORIGIN_LABELS)[]).map((o) => swatch(ORIGIN_FILL[o], ORIGIN_LABELS[o]))}
      {swatch(ORIGIN_FILL.balances, "Balances only")}
      {swatch(undefined, "Nothing", "border border-dashed border-muted-foreground/50")}
      <li className="flex items-center gap-1.5">
        <span className="flex size-3.5 items-center justify-center rounded-full bg-background text-foreground shadow-xs ring-1 ring-border" aria-hidden>
          <Check className="size-2.5" strokeWidth={3} />
        </span>
        Adds up against statements
      </li>
      <li className="flex items-center gap-1.5">
        <span className="flex size-3.5 items-center justify-center rounded-full bg-background text-foreground shadow-xs ring-1 ring-border" aria-hidden>
          <TriangleAlert className="size-2.5" strokeWidth={2.5} />
        </span>
        Needs a look
      </li>
    </ul>
  );
}
