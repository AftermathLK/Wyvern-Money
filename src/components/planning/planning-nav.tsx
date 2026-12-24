"use client";

import { CreditCard, Gift, Sunset, Target } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/planning", label: "Debt payoff", icon: CreditCard, exact: true },
  { href: "/planning/goals", label: "Goals", icon: Target },
  { href: "/planning/bonuses", label: "Bonuses", icon: Gift },
  { href: "/planning/retirement", label: "Retirement", icon: Sunset },
];

export function PlanningNav() {
  return <SectionTabs label="Planning sections" tabs={TABS} />;
}
