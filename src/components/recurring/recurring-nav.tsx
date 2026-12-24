"use client";

import { CalendarSync, Repeat, TrendingUp } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/recurring", label: "Bills & income", icon: Repeat, exact: true },
  { href: "/recurring/subscriptions", label: "Subscriptions", icon: CalendarSync },
  { href: "/recurring/forecast", label: "Forecast", icon: TrendingUp },
];

export function RecurringNav() {
  return <SectionTabs label="Recurring sections" tabs={TABS} />;
}
