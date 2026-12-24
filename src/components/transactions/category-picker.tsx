"use client";

import { Check, CircleDashed, Plus, Settings2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { CategoryDialog } from "@/components/budget/category-dialogs";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { CategoryOption } from "@/lib/data/transactions";
import { cleanCategoryName } from "@/lib/finance/category-edit";
import { cn } from "@/lib/utils";

export function CategoryPicker({
  options,
  value,
  onChange,
  children,
  noneLabel = "Uncategorized",
  allowNone = true,
  align = "start",
  disabled,
  open: openProp,
  onOpenChange,
}: {
  options: CategoryOption[];
  value: string | null | undefined;
  onChange: (categoryId: string | null) => void;
  children: React.ReactNode;
  noneLabel?: string;
  allowNone?: boolean;
  align?: "start" | "end" | "center";
  disabled?: boolean;
  /** Open from outside (quick review opens it with a key); uncontrolled when left out. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (o: boolean) => {
    if (openProp === undefined) setOpenState(o);
    onOpenChange?.(o);
  };
  const [search, setSearch] = useState("");
  /** The "New category" form, prefilled with what was typed in the search. */
  const [creating, setCreating] = useState<string | null>(null);
  const groups = useMemo(() => {
    const map = new Map<string, CategoryOption[]>();
    for (const o of options) {
      const list = map.get(o.groupName) ?? [];
      list.push(o);
      map.set(o.groupName, list);
    }
    return [...map.entries()];
  }, [options]);

  function pick(id: string | null) {
    setOpen(false);
    if (id !== (value ?? null)) onChange(id);
  }

  function startCreate() {
    setOpen(false);
    setCreating(cleanCategoryName(search));
  }

  if (disabled) return <>{children}</>;

  const typed = cleanCategoryName(search);

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setSearch("");
        }}
      >
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent className="flex max-h-(--radix-popover-content-available-height) w-72 flex-col p-0" align={align} collisionPadding={8}>
          <Command label="Categories" className="h-auto min-h-0 flex-1">
            <CommandInput placeholder="Search categories…" value={search} onValueChange={setSearch} />
            <CommandList className="max-h-80 min-h-0 flex-1">
              <CommandEmpty>No category found.</CommandEmpty>
              {allowNone && (
                <CommandGroup>
                  <CommandItem value={`__none ${noneLabel}`} onSelect={() => pick(null)}>
                    <CircleDashed className="text-muted-foreground" />
                    {noneLabel}
                    {!value && <Check className="ml-auto" />}
                  </CommandItem>
                </CommandGroup>
              )}
              {groups.map(([group, items]) => (
                <CommandGroup key={group} heading={group}>
                  {items.map((o) => (
                    <CommandItem key={o.id} value={`${o.name} ${group} ${o.id}`} onSelect={() => pick(o.id)}>
                      <span className={cn("size-2 shrink-0 rounded-full", o.scope === "personal" ? "bg-networth" : "bg-muted-foreground/50")} />
                      <span className="truncate">{o.name}</span>
                      {value === o.id && <Check className="ml-auto" />}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
          <div className="flex shrink-0 items-center gap-1 border-t border-hairline p-1">
            <button
              type="button"
              onClick={startCreate}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
            >
              <Plus className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{typed ? `New category “${typed}”…` : "New category…"}</span>
            </button>
            <Link
              href="/budget/categories"
              onClick={() => setOpen(false)}
              className="flex size-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent"
              aria-label="Manage categories"
              title="Manage categories"
            >
              <Settings2 className="size-4" />
            </Link>
          </div>
        </PopoverContent>
      </Popover>
      {creating !== null && (
        <CategoryDialog
          target={{ mode: "create", name: creating }}
          onOpenChange={(o) => !o && setCreating(null)}
          onCreated={(c) => {
            onChange(c.id);
            router.refresh();
          }}
        />
      )}
    </>
  );
}
