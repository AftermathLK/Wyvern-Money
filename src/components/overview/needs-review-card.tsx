"use client";

import { Check, CheckCheck, CircleDashed, Inbox } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { dayLabel } from "@/lib/dates";
import { Money } from "@/components/common/money";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { markReviewedAction, updateTransactionAction } from "@/lib/actions/transactions";
import { callAction } from "@/lib/call-action";
import type { ReviewItem } from "@/lib/data/overview";
import type { CategoryOption } from "@/lib/data/transactions";
import { readAgain } from "@/lib/read-again";
import { cn } from "@/lib/utils";

export function NeedsReviewCard({
  count,
  items,
  categoryOptions,
  categoryLabels,
  currency,
}: {
  count: number;
  items: ReviewItem[];
  categoryOptions: CategoryOption[];
  categoryLabels: Record<string, string>;
  currency: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const editable = items.filter((i) => i.editable);

  function categorize(item: ReviewItem, categoryId: string | null) {
    setBusy(item.id);
    startTransition(async () => {
      const res = await callAction(() => updateTransactionAction({ id: item.id, categoryId }));
      if (!res.ok) toast.error(res.error);
      setBusy(null);
      readAgain(router, res);
    });
  }

  function confirm(item: ReviewItem) {
    setBusy(item.id);
    startTransition(async () => {
      const res = await callAction(() => markReviewedAction({ ids: [item.id] }));
      if (!res.ok) toast.error(res.error);
      setBusy(null);
      readAgain(router, res);
    });
  }

  function markAll() {
    setBusy("all");
    startTransition(async () => {
      const res = await callAction(() => markReviewedAction({ ids: editable.map((i) => i.id) }));
      if (!res.ok) toast.error(res.error);
      else toast.success(`Marked ${res.data.updated} reviewed`);
      setBusy(null);
      readAgain(router, res);
    });
  }

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Needs review
          {count > 0 && <span className="num rounded-full bg-warning-muted px-2 py-0.5 text-xs font-medium text-warning">{count}</span>}
        </CardTitle>
        <CardDescription>New and auto-categorized transactions to confirm</CardDescription>
        {editable.length > 1 && (
          <CardAction>
            <Button size="sm" variant="ghost" onClick={markAll} disabled={pending}>
              {busy === "all" ? <Spinner /> : <CheckCheck />} Mark shown reviewed
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-hairline py-8 text-center text-sm text-muted-foreground">
            <Inbox className="size-5" aria-hidden />
            All caught up.
          </div>
        ) : (
          <ul className="divide-y divide-hairline">
            {items.map((item) => {
              const label = item.categoryId ? (categoryLabels[item.categoryId] ?? "Unknown") : null;
              return (
                <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 sm:flex-nowrap">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{item.payee}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      <span className="num">{dayLabel(item.date)}</span> · {item.accountName}
                    </div>
                  </div>
                  <Money cents={item.amountCents} currency={currency} tone="flow" className="text-sm" />
                  <div className="flex w-full items-center gap-2 sm:w-auto sm:gap-3">
                    <CategoryPicker
                      options={categoryOptions}
                      value={item.categoryId}
                      onChange={(id) => categorize(item, id)}
                      disabled={!item.editable || pending}
                      align="end"
                    >
                      <Button
                        size="sm"
                        variant="outline"
                        className={cn("min-w-0 flex-1 justify-start sm:w-36 sm:flex-none", !label && "text-muted-foreground")}
                        disabled={!item.editable || pending}
                        title={item.editable ? "Confirm or change the category" : "You have view-only access"}
                      >
                        {busy === item.id ? <Spinner /> : !label && <CircleDashed />}
                        <span className="truncate">{label ?? "Categorize"}</span>
                      </Button>
                    </CategoryPicker>
                    {item.editable && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => confirm(item)}
                        disabled={pending}
                        aria-label={label ? `Confirm ${label} for ${item.payee}` : `Mark ${item.payee} reviewed`}
                        title={label ? "Looks right — mark reviewed" : "Mark reviewed"}
                      >
                        <Check />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {count > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-x-4">
            <Button asChild variant="link" size="sm" className="px-0">
              <Link href="/transactions/review">Review one by one →</Link>
            </Button>
            {count > items.length && (
              <Button asChild variant="link" size="sm" className="px-0 text-muted-foreground">
                <Link href="/transactions?filter=review">See all {count} in the list</Link>
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
