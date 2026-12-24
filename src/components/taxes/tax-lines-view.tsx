"use client";

import { ChevronRight, PencilLine } from "lucide-react";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { TaxLineView, TaxRowView } from "@/lib/data/taxes";
import { dayLabel } from "@/lib/dates";
import { TAX_LINES, TAX_SECTIONS, type TaxSection } from "@/lib/finance/tax";
import { cn } from "@/lib/utils";
import { TaxLineDialog } from "./tax-line-dialog";

const FIRST_ROWS = 100;

const VIA_TEXT = { tag: "set on the transaction", investment: "investment income", category: null } as const;

/** The year's tax lines, a card per section; each line opens to the transactions behind it. */
export function TaxLinesView({
  lines,
  totals,
  currency,
}: {
  lines: TaxLineView[];
  totals: Record<TaxSection, number>;
  currency: string;
}) {
  const [editing, setEditing] = useState<TaxRowView | null>(null);
  return (
    <>
      {TAX_SECTIONS.map((s) => {
        const inSection = lines.filter((l) => TAX_LINES[l.line].section === s.id);
        if (!inSection.length) return null;
        return (
          <Card key={s.id} className="gap-2 py-4">
            <CardHeader className="flex items-baseline justify-between gap-3 px-4">
              <CardTitle className="text-base">{s.label}</CardTitle>
              <Money cents={totals[s.id]} currency={currency} className="text-sm font-semibold" />
            </CardHeader>
            <CardContent className="px-0">
              <ul className="divide-y divide-hairline border-t border-hairline">
                {inSection.map((l) => (
                  <TaxLineItem key={l.line} line={l} currency={currency} onEdit={setEditing} />
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
      {editing && (
        <TaxLineDialog
          key={editing.transactionId}
          transactionId={editing.transactionId}
          payee={editing.payee}
          tags={editing.tags}
          open
          onOpenChange={(o) => !o && setEditing(null)}
        />
      )}
    </>
  );
}

function TaxLineItem({ line, currency, onEdit }: { line: TaxLineView; currency: string; onEdit: (r: TaxRowView) => void }) {
  const info = TAX_LINES[line.line];
  const [all, setAll] = useState(false);
  const shown = all ? line.rows : line.rows.slice(0, FIRST_ROWS);
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-start gap-2 px-4 py-2.5 text-left hover:bg-muted/40">
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm">{info.label}</span>
            <span className="block text-xs text-muted-foreground">
              {info.form} · {line.rows.length} {line.rows.length === 1 ? "transaction" : "transactions"}
            </span>
            {info.hint && <span className="mt-0.5 block text-xs text-muted-foreground/80">{info.hint}</span>}
          </span>
          <Money cents={line.cents} currency={currency} className={cn("text-sm", line.cents < 0 && "text-outflow")} />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="mx-3 mb-2 divide-y divide-hairline rounded-lg border border-hairline sm:ml-10 sm:mr-4">
            {shown.map((r, i) => (
              <li key={`${r.transactionId}:${i}`} className="flex items-center gap-2 px-3 py-1.5 sm:gap-3">
                <span className="num hidden w-14 shrink-0 text-xs text-muted-foreground sm:block">{dayLabel(r.date)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{r.payee}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    <span className="num sm:hidden">{dayLabel(r.date)} · </span>
                    {[VIA_TEXT[r.via], r.categoryLabel, r.accountName].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Money cents={r.cents} currency={currency} className="shrink-0 text-sm" />
                {r.editable ? (
                  <Button variant="ghost" size="icon-sm" aria-label={`Tax line of ${r.payee}`} onClick={() => onEdit(r)}>
                    <PencilLine />
                  </Button>
                ) : (
                  <span className="size-7 shrink-0" />
                )}
              </li>
            ))}
            {line.rows.length > shown.length && (
              <li className="px-3 py-1.5">
                <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
                  Show all {line.rows.length}
                </Button>
              </li>
            )}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}
