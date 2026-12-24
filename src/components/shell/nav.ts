import {
  ArrowLeftRight,
  ChartColumn,
  Landmark,
  LayoutDashboard,
  Milestone,
  PiggyBank,
  ReceiptText,
  Repeat,
  Settings,
  TrendingUp,
  Wand2,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar. */
  primary?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, primary: true },
  { href: "/accounts", label: "Accounts", icon: Landmark, primary: true },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRight, primary: true },
  { href: "/budget", label: "Budget", icon: PiggyBank, primary: true },
  { href: "/reports", label: "Reports", icon: ChartColumn },
  { href: "/investments", label: "Investments", icon: TrendingUp },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/planning", label: "Planning", icon: Milestone },
  { href: "/taxes", label: "Taxes", icon: ReceiptText },
  { href: "/rules", label: "Rules & Learning", icon: Wand2 },
];

export const SETTINGS_ITEM: NavItem = { href: "/settings", label: "Settings", icon: Settings };

export function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export const AVATAR_CLASSES: Record<string, string> = {
  violet: "bg-violet-500/20 text-violet-800 ring-violet-500/40 dark:text-violet-300 dark:ring-violet-400/30",
  emerald: "bg-emerald-500/20 text-emerald-800 ring-emerald-500/40 dark:text-emerald-300 dark:ring-emerald-400/30",
  amber: "bg-amber-500/20 text-amber-800 ring-amber-500/40 dark:text-amber-300 dark:ring-amber-400/30",
  sky: "bg-sky-500/20 text-sky-800 ring-sky-500/40 dark:text-sky-300 dark:ring-sky-400/30",
  rose: "bg-rose-500/20 text-rose-800 ring-rose-500/40 dark:text-rose-300 dark:ring-rose-400/30",
  teal: "bg-teal-500/20 text-teal-800 ring-teal-500/40 dark:text-teal-300 dark:ring-teal-400/30",
};

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}
