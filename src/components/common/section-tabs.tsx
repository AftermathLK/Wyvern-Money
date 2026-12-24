"use client";

import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export interface SectionTab {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Active only on this exact path (the section's index tab). */
  exact?: boolean;
}

/** Underlined tab row for a section's sub-pages. Tabs are defined in client modules (icons are components). */
export function SectionTabs({ tabs, label }: { tabs: SectionTab[]; label: string }) {
  const pathname = usePathname();
  const nav = useRef<HTMLElement>(null);
  // On a phone the row scrolls: bring the tab someone is on into view.
  useEffect(() => {
    const row = nav.current;
    const tab = row?.querySelector('[aria-current="page"]');
    if (!row || !tab) return;
    const past = tab.getBoundingClientRect().right - row.getBoundingClientRect().right;
    if (past > 0) row.scrollLeft += past + 12;
  }, [pathname]);
  return (
    <nav ref={nav} aria-label={label} className="-mx-3 mb-6 overflow-x-auto border-b border-hairline px-3 [scrollbar-width:none] sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1">
        {tabs.map((t) => {
          const active = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
                  active ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <t.icon className="size-4" aria-hidden /> {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
