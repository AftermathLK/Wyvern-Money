"use client";

import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Global transaction search (all months). "/" focuses it. */
export function SearchBox({
  className,
  autoFocus,
  onSubmitted,
  shortcut = true,
}: {
  className?: string;
  autoFocus?: boolean;
  onSubmitted?: () => void;
  shortcut?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const urlQ = pathname === "/transactions" ? (params.get("q") ?? "") : "";
  const [value, setValue] = useState(urlQ);
  const [lastUrlQ, setLastUrlQ] = useState(urlQ);
  const ref = useRef<HTMLInputElement>(null);

  // Keep the box in sync when the URL query changes (e.g. "Clear search").
  if (urlQ !== lastUrlQ) {
    setLastUrlQ(urlQ);
    setValue(urlQ);
  }

  useEffect(() => {
    if (!shortcut) return;
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      e.preventDefault();
      ref.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);

  return (
    <form
      role="search"
      className={cn("relative", className)}
      onSubmit={(e) => {
        e.preventDefault();
        const q = value.trim();
        router.push(q ? `/transactions?q=${encodeURIComponent(q)}` : "/transactions");
        onSubmitted?.();
      }}
    >
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        ref={ref}
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search transactions"
        aria-label="Search transactions"
        className="h-8 w-full rounded-lg border border-input bg-surface pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40"
      />
      {shortcut && <Kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 lg:inline-flex">/</Kbd>}
    </form>
  );
}

/** Compact search (icon -> popover) for medium widths. */
export function SearchPopoverButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Search transactions" className={className}>
          <Search />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-2">
        <SearchBox autoFocus shortcut={false} onSubmitted={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
