import { Suspense } from "react";
import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NotificationItem } from "@/lib/data/notifications";
import type { ISOMonth } from "@/lib/dates";
import type { Scope } from "@/lib/scope";
import { CommandPalette } from "./command-palette";
import { BottomNav, MobileDrawer } from "./mobile-nav";
import { MonthPicker } from "./month-picker";
import { NotificationBell } from "./notification-bell";
import { ScopeSwitcher } from "./scope-switcher";
import { SearchBox, SearchPopoverButton } from "./search-box";
import { Sidebar } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";
import { UserMenu, type ShellUser } from "./user-menu";

export function AppShell({
  children,
  user,
  household,
  scope,
  month,
  currentMonth,
  notifications,
  sidebarCollapsed,
}: {
  children: React.ReactNode;
  user: ShellUser;
  household: { name: string; isDemo: boolean };
  scope: Scope;
  month: ISOMonth;
  currentMonth: ISOMonth;
  notifications: { items: NotificationItem[]; unread: number };
  sidebarCollapsed: boolean;
}) {
  return (
    <div className="flex min-h-dvh">
      <a
        href="#content"
        className="sr-only z-50 rounded-lg bg-background text-sm font-medium ring-1 ring-ring focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-3 focus:py-2"
      >
        Skip to the page
      </a>
      <Sidebar initialCollapsed={sidebarCollapsed} householdName={household.name} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="pt-safe sticky top-0 z-30 border-b border-hairline bg-background/80 backdrop-blur-xl">
          <div className="flex h-14 min-w-0 items-center gap-1 px-2.5 sm:gap-2 sm:px-4 lg:px-6">
            <MobileDrawer householdName={household.name} />
            <ScopeSwitcher scope={scope} />
            <MonthPicker month={month} currentMonth={currentMonth} />
            {household.isDemo && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="outline" className="hidden gap-1 border-warning/40 text-warning sm:inline-flex md:hidden lg:inline-flex">
                    <FlaskConical className="size-3" /> Demo
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>Demo Mode household with synthetic data.</TooltipContent>
              </Tooltip>
            )}
            <div className="ml-auto flex items-center gap-1">
              <Suspense fallback={null}>
                <SearchBox className="hidden w-64 xl:block 2xl:w-80" />
                <SearchPopoverButton className="hidden sm:inline-flex xl:hidden" />
              </Suspense>
              <span className="hidden sm:contents">
                <ThemeToggle />
              </span>
              <NotificationBell items={notifications.items} unread={notifications.unread} />
              <UserMenu user={user} />
            </div>
          </div>
        </header>
        <main id="content" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 px-3 outline-none pt-5 pb-24 sm:px-4 md:pb-10 lg:px-8 lg:pt-7">
          {children}
        </main>
      </div>
      <BottomNav />
      <CommandPalette scope={scope} isAdmin={user.role !== "member"} />
    </div>
  );
}
