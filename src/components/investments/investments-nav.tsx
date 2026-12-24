"use client";

import { Gem, TrendingUp } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/investments", label: "Holdings", icon: TrendingUp, exact: true },
  { href: "/investments/collections", label: "Collections", icon: Gem },
];

export function InvestmentsNav() {
  return <SectionTabs label="Investment sections" tabs={TABS} />;
}
