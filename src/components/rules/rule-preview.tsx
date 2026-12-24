"use client";

import { Lock, PenLine } from "lucide-react";
import { Money } from "@/components/common/money";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import type { RulePreview } from "@/lib/actions/rules";
import { dayLabel } from "@/lib/dates";
import { CHANGE_LABEL } from "./rule-summary";

/** Counts + a sample of matching rows for the rule builder and the retroactive-run dialog. */
export function RulePreviewPanel({
  preview,
  error,
  loading,
  currency,
  categoryLabels,
  lookbackDays,
}: {
  preview: RulePreview | null;
  error: string | null;
  loading: boolean;
  currency: string;
  categoryLabels: Record<string, string>;
  lookbackDays: number;
}) {
  const years = Math.round(lookbackDays / 365);
  return (
    <div className="flex min-h-0 flex-col gap-3" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Live preview</h3>
        {loading && <Spinner className="size-3.5 text-muted-foreground" />}
      </div>
      {error ? (
        <p className="rounded-md border border-dashed border-hairline p-3 text-xs text-muted-foreground">{error}</p>
      ) : !preview ? (
        <p className="rounded-md border border-dashed border-hairline p-3 text-xs text-muted-foreground">Add a condition to see which transactions match.</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-muted/40 p-2">
              <dt className="text-[11px] text-muted-foreground">Match</dt>
              <dd className="num text-lg font-semibold">{preview.matched}</dd>
            </div>
            <div className="rounded-md bg-muted/40 p-2">
              <dt className="text-[11px] text-muted-foreground">Would change</dt>
              <dd className="num text-lg font-semibold">{preview.wouldChange}</dd>
            </div>
            <div className="rounded-md bg-muted/40 p-2">
              <dt className="text-[11px] text-muted-foreground">Hand-edited</dt>
              <dd className="num text-lg font-semibold">{preview.wouldChangeEdited}</dd>
            </div>
          </dl>
          <p className="text-[11px] text-muted-foreground">
            Your visible transactions from the last {years} year{years === 1 ? "" : "s"}.
            {preview.readOnly > 0 && ` ${preview.readOnly} match on accounts you can only view and are never changed by you.`}
          </p>
          {preview.sample.length > 0 ? (
            <ul className="-mx-1 grid max-h-80 gap-px overflow-y-auto text-xs">
              {preview.sample.map((r) => (
                <li key={r.id} className="flex items-start gap-2 rounded-md px-1 py-1.5 hover:bg-muted/40">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{r.payee}</span>
                      {!r.editable && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="View only" />}
                      {r.userEdited && <PenLine className="size-3 shrink-0 text-muted-foreground" aria-label="Edited by hand" />}
                    </div>
                    <div className="truncate text-muted-foreground">
                      {dayLabel(r.date, true)} · {r.accountName} · {r.isTransfer ? "Transfer" : r.isSplit ? "Split" : r.categoryId ? (categoryLabels[r.categoryId] ?? "Category") : "Uncategorized"}
                    </div>
                    {r.changes.length > 0 && r.editable && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {r.changes.map((c) => (
                          <Badge key={c} variant="secondary" className="h-4 px-1.5 text-[10px]">
                            {CHANGE_LABEL[c] ?? c}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                  <Money cents={r.amountCents} currency={currency} tone="flow" className="shrink-0" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No transactions match yet — the rule will still run on new ones.</p>
          )}
          {preview.matched > preview.sample.length && preview.sample.length > 0 && (
            <p className="text-[11px] text-muted-foreground">Showing the newest {preview.sample.length} of {preview.matched}.</p>
          )}
        </>
      )}
    </div>
  );
}
