"use client";

import { ArrowLeftRight, BrainCircuit, ListOrdered, Sparkles } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/rules", label: "Rules", icon: ListOrdered, exact: true },
  { href: "/rules/memory", label: "Merchant memory", icon: BrainCircuit },
  { href: "/rules/ai", label: "AI categorizer", icon: Sparkles },
  { href: "/rules/transfers", label: "Transfers", icon: ArrowLeftRight },
];

export function RulesNav() {
  return <SectionTabs label="Rules & Learning sections" tabs={TABS} />;
}
