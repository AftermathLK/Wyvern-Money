"use client";

import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TaxLine } from "@/lib/db/schema";
import { TAX_LINE_IDS, TAX_LINES, TAX_SECTIONS } from "@/lib/finance/tax";

/** Extra choices above the lines: their value and label. */
export interface TaxLineExtra {
  value: string;
  label: string;
}

/**
 * A picker of tax lines grouped by section, with a few non-line choices first (e.g. "Not on a tax
 * line"). Values are a tax line id or one of the extras' values.
 */
export function TaxLineSelect({
  value,
  onChange,
  extras,
  ariaLabel,
  disabled,
  size = "sm",
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  extras: TaxLineExtra[];
  ariaLabel: string;
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size={size} aria-label={ariaLabel} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {extras.map((e) => (
          <SelectItem key={e.value} value={e.value}>
            {e.label}
          </SelectItem>
        ))}
        {TAX_SECTIONS.map((s) => (
          <SelectGroup key={s.id}>
            <SelectSeparator />
            <SelectLabel>{s.label}</SelectLabel>
            {TAX_LINE_IDS.filter((l) => TAX_LINES[l].section === s.id).map((l: TaxLine) => (
              <SelectItem key={l} value={l}>
                {TAX_LINES[l].label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}
