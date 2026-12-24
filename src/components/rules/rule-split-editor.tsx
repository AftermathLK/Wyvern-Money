"use client";

import { ChevronDown, Plus, X } from "lucide-react";
import { CategoryPicker } from "@/components/transactions/category-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CategoryOption } from "@/lib/data/transactions";
import { formatBpsPercent, parsePercentBps, RULE_SPLIT_MAX_PARTS } from "@/lib/finance/rule-split";
import { cn } from "@/lib/utils";

export interface SplitPartForm {
  categoryId: string | null;
  /** A percentage ("33.33") or an amount ("20.00"), as typed. */
  value: string;
}

export interface SplitForm {
  mode: "percent" | "fixed";
  parts: SplitPartForm[];
  restCategoryId: string | null;
}

export const EMPTY_SPLIT: SplitForm = {
  mode: "percent",
  parts: [
    { categoryId: null, value: "" },
    { categoryId: null, value: "" },
  ],
  restCategoryId: null,
};

function CategoryButton({
  options,
  labels,
  value,
  onChange,
  placeholder,
}: {
  options: CategoryOption[];
  labels: Record<string, string>;
  value: string | null;
  onChange: (id: string | null) => void;
  placeholder: string;
}) {
  const name = value ? (labels[value] ?? "Category") : null;
  return (
    <CategoryPicker options={options} value={value} onChange={onChange} noneLabel="No category">
      <Button variant="outline" size="sm" className="min-w-0 flex-1 justify-between font-normal">
        <span className={cn("truncate", !name && "text-muted-foreground")}>{name ?? placeholder}</span>
        <ChevronDown className="opacity-50" />
      </Button>
    </CategoryPicker>
  );
}

/** "€" for EUR; "$" for every dollar (the narrow form fits the box). */
const symbolOf = (currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;

/** The parts of a split rule: categories with percentages, or with amounts plus a category for the rest. */
export function RuleSplitEditor({
  value,
  onChange,
  options,
  labels,
  currency,
}: {
  value: SplitForm;
  onChange: (v: SplitForm) => void;
  options: CategoryOption[];
  labels: Record<string, string>;
  currency: string;
}) {
  const currencySymbol = symbolOf(currency);
  const setPart = (i: number, patch: Partial<SplitPartForm>) => onChange({ ...value, parts: value.parts.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const minParts = value.mode === "percent" ? 2 : 1;
  const maxParts = value.mode === "percent" ? RULE_SPLIT_MAX_PARTS : RULE_SPLIT_MAX_PARTS - 1;
  const typed = value.parts.map((p) => parsePercentBps(p.value));
  const total = typed.reduce<number>((n, b) => n + (b ?? 0), 0);

  return (
    <div className="grid gap-2 rounded-md border border-hairline p-2.5">
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={value.mode}
        onValueChange={(m) => m && onChange({ ...value, mode: m as SplitForm["mode"], parts: value.parts.map((p) => ({ ...p, value: "" })) })}
        aria-label="How to split"
        className="justify-start"
      >
        <ToggleGroupItem value="percent">By percent</ToggleGroupItem>
        <ToggleGroupItem value="fixed">Amounts, then the rest</ToggleGroupItem>
      </ToggleGroup>

      {value.parts.map((p, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <CategoryButton options={options} labels={labels} value={p.categoryId} onChange={(id) => setPart(i, { categoryId: id })} placeholder="Pick a category" />
          <div className="relative w-24 shrink-0">
            {value.mode === "fixed" && <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-xs text-muted-foreground">{currencySymbol}</span>}
            <Input
              aria-label={value.mode === "percent" ? `Part ${i + 1} percent` : `Part ${i + 1} amount`}
              inputMode="decimal"
              value={p.value}
              onChange={(e) => setPart(i, { value: e.target.value })}
              placeholder={value.mode === "percent" ? "0" : "0.00"}
              className={cn("num h-8 text-right", value.mode === "fixed" ? "pl-5" : "pr-6")}
            />
            {value.mode === "percent" && <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground">%</span>}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove part ${i + 1}`}
            disabled={value.parts.length <= minParts}
            onClick={() => onChange({ ...value, parts: value.parts.filter((_, j) => j !== i) })}
          >
            <X />
          </Button>
        </div>
      ))}

      {value.mode === "fixed" && (
        <div className="flex items-center gap-1.5">
          <CategoryButton
            options={options}
            labels={labels}
            value={value.restCategoryId}
            onChange={(id) => onChange({ ...value, restCategoryId: id })}
            placeholder="Pick a category for the rest"
          />
          <span className="w-24 shrink-0 pr-1 text-right text-xs text-muted-foreground">the rest</span>
          <span className="size-8 shrink-0" aria-hidden />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="xs"
          disabled={value.parts.length >= maxParts}
          onClick={() => onChange({ ...value, parts: [...value.parts, { categoryId: null, value: "" }] })}
        >
          <Plus /> Add a part
        </Button>
        {value.mode === "percent" && (
          <span className={cn("num text-xs", total === 10_000 ? "text-muted-foreground" : "text-warning")}>
            {total === 10_000 ? "Adds up to 100%" : total < 10_000 ? `${formatBpsPercent(10_000 - total)} left to give` : `${formatBpsPercent(total - 10_000)} over 100%`}
          </span>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {value.mode === "percent"
          ? "Each charge is shared to the cent; a leftover cent goes to the part that was closest to getting it."
          : "The amounts come off first, the rest goes to the last category. A charge smaller than the amounts goes to that last category and is marked for review."}
      </p>
    </div>
  );
}
