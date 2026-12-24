"use client";

import { Check } from "lucide-react";
import { useRef, useState } from "react";
import { paletteMatch } from "@/components/shell/palette-pages";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CustomChoice } from "@/lib/data/report-pages";
import type { FilterList } from "@/lib/finance/custom-report";
import { cn } from "@/lib/utils";

/**
 * One filter of a custom report: pick values, then "only these" or "all but these". Changes apply when the list
 * closes, so picking five categories is one reload, not five.
 */
export function FilterPicker({
  label,
  icon,
  choices,
  value,
  onChange,
  noun,
}: {
  label: string;
  icon: React.ReactNode;
  choices: CustomChoice[];
  value: FilterList;
  onChange: (v: FilterList) => void;
  /** "accounts", "categories"…: the button says "3 categories". */
  noun: [string, string];
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterList>(value);
  const search = useRef<HTMLInputElement>(null);
  const known = new Map(choices.map((c) => [c.value, c]));
  const missing = value.values.filter((v) => !known.has(v));
  const groups = new Map<string, CustomChoice[]>();
  for (const c of choices) groups.set(c.group ?? "", [...(groups.get(c.group ?? "") ?? []), c]);

  function toggle(v: string) {
    setDraft((d) => ({ ...d, values: d.values.includes(v) ? d.values.filter((x) => x !== v) : [...d.values, v] }));
  }

  function openChange(o: boolean) {
    if (o) setDraft(value);
    else if (draft.mode !== value.mode || draft.values.length !== value.values.length || draft.values.some((v) => !value.values.includes(v))) {
      onChange(draft.values.length ? draft : { mode: "only", values: [] });
    }
    setOpen(o);
  }

  const n = value.values.length;
  const one = n === 1 ? (known.get(value.values[0])?.label ?? "1 not available") : null;
  const text = !n ? label : `${value.mode === "except" ? "Not " : ""}${one ?? `${n} ${noun[1]}`}`;

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={cn("max-w-56", n && "border-networth/50 text-networth")} aria-label={`${label} filter`}>
          {icon}
          <span className="truncate">{text}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          search.current?.focus();
        }}
      >
        <div className="flex items-center gap-2 border-b border-hairline p-2">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={draft.mode}
            onValueChange={(m) => m && setDraft((d) => ({ ...d, mode: m as FilterList["mode"] }))}
            aria-label="Only these, or all but these"
          >
            <ToggleGroupItem value="only" className="px-2.5 text-xs">
              Only these
            </ToggleGroupItem>
            <ToggleGroupItem value="except" className="px-2.5 text-xs">
              All but these
            </ToggleGroupItem>
          </ToggleGroup>
          {draft.values.length > 0 && (
            <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setDraft({ mode: "only", values: [] })}>
              Clear
            </Button>
          )}
        </div>
        {/* Every typed word must appear in the name (the palette's rule), never scattered letters. */}
        <Command label={label} filter={paletteMatch} className="h-auto min-h-0 flex-1">
          <CommandInput ref={search} placeholder={`Search ${noun[1]}…`} />
          <CommandList className="max-h-72 min-h-0 flex-1">
            <CommandEmpty>No {noun[1]} found.</CommandEmpty>
            {missing.length > 0 && (
              <CommandGroup heading="Not available any more">
                {missing.map((v) => (
                  <CommandItem key={v} value={`missing:${v}`} keywords={["removed", "no longer shared"]} onSelect={() => toggle(v)}>
                    <Check className={cn("size-4", draft.values.includes(v) ? "opacity-100" : "opacity-0")} />
                    <span className="truncate text-muted-foreground">Removed or no longer shared</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {[...groups].map(([group, list]) => (
              <CommandGroup key={group || "_"} heading={group || undefined}>
                {list.map((c) => (
                  <CommandItem key={c.value} value={`v:${c.value}`} keywords={[c.label, c.group ?? ""]} onSelect={() => toggle(c.value)}>
                    <Check className={cn("size-4", draft.values.includes(c.value) ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{c.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
        <div className="border-t border-hairline px-3 py-2 text-xs text-muted-foreground">
          {draft.values.length
            ? `${draft.values.length} ${draft.values.length === 1 ? noun[0] : noun[1]} picked. Applies when this closes.`
            : `None picked: every ${noun[0]} counts.`}
        </div>
      </PopoverContent>
    </Popover>
  );
}
