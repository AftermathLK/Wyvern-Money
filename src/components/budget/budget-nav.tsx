"use client";

import { CalendarRange, PiggyBank, Tags } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/budget", label: "Budget", icon: PiggyBank, exact: true },
  { href: "/budget/year", label: "Year", icon: CalendarRange },
  { href: "/budget/categories", label: "Categories", icon: Tags },
];

export function BudgetNav() {
  return <SectionTabs label="Budget sections" tabs={TABS} />;
}
