"use client";

import { CalendarRange, Copy, Info } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import type { DuplicateMatch, ImportCoverage } from "@/lib/actions/imports";
import type { ImportPageData } from "@/lib/data/imports";
import { dayLabel } from "@/lib/dates";
import type { ImportTxRow } from "@/lib/import/csv";
import { cn } from "@/lib/utils";

const SHOW = 100;

export interface Review {
  rows: ImportTxRow[];
  matches: (DuplicateMatch | null)[];
  /** The earlier imports' rows the check compared these with, for the commit. */
  known?: string[];
  coverage?: ImportCoverage[];
  /** Indexes of duplicate rows the person chose to import anyway. */
  forced: Set<number>;
  /** Indexes of new rows the person chose to leave out. */
  dropped: Set<number>;
}

/**
 * What a review commits: new rows unless left out, likely duplicates only when ticked, and rows
 * matching a transaction recorded from a bank alert email (not ticked) confirm it instead.
 */
export function chosenRows(review: Pick<Review, "rows" | "matches" | "forced" | "dropped">) {
  const rows: ImportTxRow[] = [];
  const confirm: { id: string; row: ImportTxRow }[] = [];
  review.rows.forEach((r, i) => {
    const m = review.matches[i];
    if (!m ? !review.dropped.has(i) : review.forced.has(i)) rows.push(r);
    else if (m?.alertId) confirm.push({ id: m.alertId, row: r });
  });
  return { rows, confirm };
}

/** Tops every review: the list looks like a result, but leaving the page now imports nothing. */
export function NotSavedYet({ children }: { children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2.5 text-sm" role="status">
      <Info className="size-4 shrink-0 text-warning" aria-hidden />
      <p className="min-w-0 flex-1 basis-60">
        <span className="font-medium">Nothing is saved yet.</span> This is only a check: if you leave now, none of it is added.
      </p>
      {children}
    </div>
  );
}

/** What each account already holds over the file's dates: the time frame an import may overlap. */
export function CoverageNote({ coverage, data, compact }: { coverage: ImportCoverage[]; data: ImportPageData; compact?: boolean }) {
  const name = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? "This account";
  return (
    <ul className={cn("grid gap-1 text-sm", compact ? "text-xs text-muted-foreground" : "rounded-lg border border-hairline bg-muted/20 px-3 py-2.5")}>
      {coverage.map((c) => (
        <li key={c.accountId} className="flex gap-1.5">
          <CalendarRange className={cn("mt-0.5 shrink-0 text-muted-foreground", compact ? "size-3" : "size-4")} aria-hidden />
          <span>
            {c.existing ? (
              <>
                <span className="font-medium text-foreground">{name(c.accountId)}</span> already has{" "}
                <span className="num">{c.existing.toLocaleString("en-US")}</span> transaction{c.existing === 1 ? "" : "s"} from {dayLabel(c.from, true)} to{" "}
                {dayLabel(c.to, true)} (<span className="num">{c.synced.toLocaleString("en-US")}</span> synced, from alert emails or added by hand,{" "}
                <span className="num">{c.imported.toLocaleString("en-US")}</span> imported).
              </>
            ) : (
              <>
                Nothing in <span className="font-medium text-foreground">{name(c.accountId)}</span> yet from {dayLabel(c.from, true)} to {dayLabel(c.to, true)}.
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Likely duplicates (skipped unless ticked) and new rows (imported unless unticked). */
export function ReviewLists({ review, setReview, data }: { review: Review; setReview: (r: Review) => void; data: ImportPageData }) {
  const [showDup, setShowDup] = useState(SHOW);
  const [showNew, setShowNew] = useState(SHOW);
  const dupIdx = review.matches.flatMap((m, i) => (m ? [i] : []));
  const alerts = review.matches.filter((m) => m?.alertId).length;
  const newIdx = review.matches.flatMap((m, i) => (m ? [] : [i]));
  const accountName = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? "";
  const multiAccount = new Set(review.rows.map((r) => r.accountId)).size > 1;

  function toggle(set: "forced" | "dropped", i: number, on: boolean) {
    const next = new Set(review[set]);
    if (on) next.add(i);
    else next.delete(i);
    setReview({ ...review, [set]: next });
  }

  const row = (i: number, set: "forced" | "dropped") => {
    const r = review.rows[i];
    const m = review.matches[i];
    const checked = set === "forced" ? review.forced.has(i) : !review.dropped.has(i);
    return (
      <li key={i} className="flex items-start gap-3 px-3 py-2">
        <Checkbox
          checked={checked}
          onCheckedChange={(v) => toggle(set, i, set === "forced" ? v === true : v !== true)}
          aria-label={`Import ${r.description}`}
          className="mt-0.5"
        />
        <div className="min-w-0 flex-1 text-xs">
          <div className="truncate font-medium">{r.description}</div>
          <div className="text-muted-foreground">
            {dayLabel(r.date, true)}
            {multiAccount && ` · ${accountName(r.accountId)}`}
            {m &&
              (m.file ? (
                <>
                  {" "}
                  · also in <span className="text-foreground">{m.file}</span>
                  {m.date !== r.date && <> on {dayLabel(m.date, true)}</>}
                </>
              ) : m.alertId ? (
                <>
                  {" "}
                  · confirms <span className="text-foreground">{m.payee}</span> on {dayLabel(m.date, true)}, from an alert email
                </>
              ) : (
                <>
                  {" "}
                  · matches <span className="text-foreground">{m.payee}</span> on {dayLabel(m.date, true)}
                  {m.imported && " (from an earlier import)"}
                </>
              ))}
          </div>
        </div>
        <Money cents={r.amountCents} tone="flow" currency={data.accounts.find((a) => a.id === r.accountId)?.currency} className="shrink-0 text-xs" />
      </li>
    );
  };

  return (
    <>
      {dupIdx.length > 0 && (
        <Card className="gap-0 border-hairline py-0">
          <CardHeader className="border-b border-hairline py-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <Copy className="size-4" /> Likely duplicates — skipped unless you tick them
            </CardTitle>
            <CardDescription>
              Same account and amount, dated within three days of a transaction already here (or in another of these files).
              {alerts > 0 &&
                ` ${alerts === 1 ? "One was" : `${alerts.toLocaleString("en-US")} were`} recorded from bank alert emails: the import confirms ${alerts === 1 ? "it" : "them"} and gives ${alerts === 1 ? "it" : "them"} the file’s description.`}
            </CardDescription>
          </CardHeader>
          <ul className="max-h-96 divide-y divide-hairline overflow-y-auto">{dupIdx.slice(0, showDup).map((i) => row(i, "forced"))}</ul>
          {dupIdx.length > showDup && (
            <Button variant="ghost" size="sm" className="m-2 justify-self-center" onClick={() => setShowDup((n) => n + SHOW)}>
              Show more
            </Button>
          )}
        </Card>
      )}

      {newIdx.length > 0 && (
        <Card className="gap-0 border-hairline py-0">
          <CardHeader className="border-b border-hairline py-4">
            <CardTitle className="text-base">New transactions</CardTitle>
            <CardDescription>Untick anything you don’t want.</CardDescription>
          </CardHeader>
          <ul className="max-h-96 divide-y divide-hairline overflow-y-auto">{newIdx.slice(0, showNew).map((i) => row(i, "dropped"))}</ul>
          {newIdx.length > showNew && (
            <Button variant="ghost" size="sm" className="m-2 justify-self-center" onClick={() => setShowNew((n) => n + SHOW)}>
              Show more ({(newIdx.length - showNew).toLocaleString("en-US")} left)
            </Button>
          )}
        </Card>
      )}
    </>
  );
}
