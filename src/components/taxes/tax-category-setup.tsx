"use client";

import { ChevronRight, EyeOff, Lock, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { setCategoryTaxLineAction } from "@/lib/actions/taxes";
import { callAction, type CalledResult } from "@/lib/call-action";
import type { TaxCategorySetup as SetupRow } from "@/lib/data/taxes";
import type { TaxLine } from "@/lib/db/schema";
import { isTaxLine, TAX_LINES } from "@/lib/finance/tax";
import { readAgain } from "@/lib/read-again";
import { cn } from "@/lib/utils";
import { TaxLineSelect } from "./tax-line-select";

const OFF = "off";

/**
 * Which categories feed which tax line. Family categories are shared (anyone may set them, as anyone
 * may edit them); personal ones are the viewer's own. Names suggest a line; nothing is set until a
 * person picks it.
 */
export function TaxCategorySetup({ categories }: { categories: SetupRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const anySet = categories.some((c) => c.taxLine);
  const suggested = categories.filter((c) => c.suggestion);

  const groups: { name: string; rows: SetupRow[] }[] = [];
  for (const c of categories) {
    const g = groups.at(-1);
    if (g && g.name === c.groupName) g.rows.push(c);
    else groups.push({ name: c.groupName, rows: [c] });
  }

  function set(rows: { id: string; taxLine: TaxLine | null }[], done: string) {
    setBusy(rows.length === 1 ? rows[0].id : "all");
    startTransition(async () => {
      let res: CalledResult<unknown> = { ok: true, data: null };
      for (const r of rows) {
        res = await callAction(() => setCategoryTaxLineAction({ categoryId: r.id, taxLine: r.taxLine }));
        if (!res.ok) {
          toast.error(res.error);
          break;
        }
      }
      setBusy(null);
      if (res.ok) toast.success(done);
      readAgain(router, res);
    });
  }

  return (
    <Card className="gap-3">
      <Collapsible defaultOpen={!anySet}>
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <CollapsibleTrigger className="group flex min-w-0 items-start gap-2 text-left">
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
            <span className="min-w-0">
              <CardTitle className="text-base">Categories on tax lines</CardTitle>
              <CardDescription className="mt-1">
                A category on a line counts its transactions there: income from bank and taxable investment accounts, payments
                from those and cards (never transfers, loan or retirement accounts). Family categories are set for everyone;
                a single transaction can still be changed from its menu.
              </CardDescription>
            </span>
          </CollapsibleTrigger>
          {suggested.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                set(
                  suggested.map((c) => ({ id: c.id, taxLine: c.suggestion })),
                  `${suggested.length} ${suggested.length === 1 ? "category" : "categories"} put on tax lines.`,
                )
              }
            >
              {busy === "all" ? <Spinner /> : <Sparkles />} Use {suggested.length} {suggested.length === 1 ? "suggestion" : "suggestions"}
            </Button>
          )}
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="grid gap-4 pt-2">
            {groups.map((g) => (
              <section key={g.name}>
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">{g.name}</h3>
                <ul className="divide-y divide-hairline rounded-lg border border-hairline">
                  {g.rows.map((c) => (
                    <li key={c.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2", busy === c.id && "opacity-60")}>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-sm">
                          <span className="truncate">{c.name}</span>
                          {c.scope === "personal" && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Just for you" />}
                          {c.isHidden && <EyeOff className="size-3 shrink-0 text-muted-foreground" aria-label="Hidden" />}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">
                          {c.rowCount ? `${c.rowCount} ${c.rowCount === 1 ? "transaction" : "transactions"} this year` : "None this year"}
                          {c.suggestion && (
                            <>
                              {" · "}
                              <button
                                type="button"
                                className="text-primary underline-offset-2 hover:underline disabled:opacity-50"
                                disabled={pending}
                                onClick={() => set([{ id: c.id, taxLine: c.suggestion }], `${c.name}: ${TAX_LINES[c.suggestion!].label}.`)}
                              >
                                Use {TAX_LINES[c.suggestion].label}?
                              </button>
                            </>
                          )}
                        </span>
                      </span>
                      <TaxLineSelect
                        value={c.taxLine ?? OFF}
                        onChange={(v) => {
                          const taxLine = isTaxLine(v) ? v : null;
                          set([{ id: c.id, taxLine }], taxLine ? `${c.name}: ${TAX_LINES[taxLine].label}.` : `${c.name} is off the tax lines.`);
                        }}
                        extras={[{ value: OFF, label: "Not on a tax line" }]}
                        ariaLabel={`Tax line for ${c.name}`}
                        disabled={pending}
                        className="w-full sm:w-64"
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
