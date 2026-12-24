"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { Suspense, useState } from "react";
import { Wordmark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { isActive, NAV_ITEMS } from "./nav";
import { SearchBox } from "./search-box";
import { NavList } from "./sidebar";

/** Hamburger drawer (top bar, < md). */
export function MobileDrawer({ householdName }: { householdName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation">
          <Menu />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 bg-sidebar px-3">
        <SheetHeader className="px-1">
          <SheetTitle>
            <Wordmark />
          </SheetTitle>
          <SheetDescription>{householdName}</SheetDescription>
        </SheetHeader>
        <Suspense fallback={null}>
          <SearchBox shortcut={false} onSubmitted={() => setOpen(false)} className="sm:hidden" />
        </Suspense>
        <div className="flex min-h-0 flex-1 flex-col pb-6">
          <NavList onNavigate={() => setOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Bottom tab bar (< md). */
export function BottomNav() {
  const pathname = usePathname();
  const items = NAV_ITEMS.filter((i) => i.primary);
  return (
    <nav
      aria-label="Primary"
      className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-hairline bg-background/85 backdrop-blur-xl md:hidden"
    >
      <ul className="mx-auto grid max-w-md grid-cols-4">
        {items.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-14 flex-col items-center justify-center gap-1 text-[11px] text-muted-foreground transition-colors",
                  active && "text-foreground",
                )}
              >
                <item.icon className={cn("size-5", active && "text-networth")} />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
