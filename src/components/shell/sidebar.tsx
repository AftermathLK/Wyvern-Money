"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useState, useTransition } from "react";
import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { setSidebarCollapsedAction } from "@/lib/actions/ui";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { cn } from "@/lib/utils";
import { isActive, NAV_ITEMS, SETTINGS_ITEM, type NavItem } from "./nav";

function NavLink({ item, collapsed, onNavigate }: { item: NavItem; collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = isActive(pathname, item.href);
  const link = (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex h-9 shrink-0 items-center gap-3 rounded-lg px-2.5 text-sm text-sidebar-foreground/75 transition-colors",
        "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
        collapsed && "justify-center px-0",
      )}
    >
      <item.icon className={cn("size-4 shrink-0", active ? "text-sidebar-primary" : "opacity-80")} />
      {!collapsed && <span className="truncate">{item.label}</span>}
    </Link>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
}

export function NavList({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="-mx-3 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-0.5">
      {NAV_ITEMS.map((item) => (
        <NavLink key={item.href} item={item} collapsed={collapsed} onNavigate={onNavigate} />
      ))}
      <div className="mt-auto pt-4">
        <NavLink item={SETTINGS_ITEM} collapsed={collapsed} onNavigate={onNavigate} />
      </div>
    </nav>
  );
}

export function Sidebar({ initialCollapsed, householdName }: { initialCollapsed: boolean; householdName: string }) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [, startTransition] = useTransition();

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    startTransition(async () => {
      await callAction(() => setSidebarCollapsedAction(next), NO_ANSWER_READ);
    });
  }

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-3 py-4 transition-[width] duration-200 md:flex",
        collapsed ? "w-[68px]" : "w-60",
      )}
    >
      <div className={cn("mb-6 flex items-center gap-2.5 px-1", collapsed && "justify-center px-0")}>
        <LogoMark className="size-8" />
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <div className="truncate text-sm font-semibold tracking-tight">Wyvern Money</div>
            <div className="truncate text-xs text-muted-foreground">{householdName}</div>
          </div>
        )}
      </div>
      <NavList collapsed={collapsed} />
      <Button
        variant="ghost"
        size="sm"
        onClick={toggle}
        className={cn("mt-2 justify-start gap-3 text-muted-foreground", collapsed && "justify-center")}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        {!collapsed && <span>Collapse</span>}
      </Button>
    </aside>
  );
}
