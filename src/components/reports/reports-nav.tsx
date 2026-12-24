"use client";

import { BadgePercent, CalendarRange, ChartColumn, Shapes, SlidersHorizontal, Store, Waypoints } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/reports", label: "Cash flow", icon: ChartColumn, exact: true },
  { href: "/reports/categories", label: "Categories", icon: Shapes },
  {
    href: "/reports/year-over-year",
    label: "Year over year",
    icon: CalendarRange,
  },
  { href: "/reports/merchants", label: "Merchants", icon: Store },
  { href: "/reports/fees", label: "Fees", icon: BadgePercent },
  { href: "/reports/flow", label: "Flow", icon: Waypoints },
  { href: "/reports/custom", label: "Custom", icon: SlidersHorizontal },
];

export function ReportsNav() {
  return <SectionTabs label="Report sections" tabs={TABS} />;
}
