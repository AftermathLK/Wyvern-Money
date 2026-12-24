"use client";

import { CalendarCheck, CreditCard, FileCheck, Landmark } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/accounts", label: "Accounts", icon: Landmark, exact: true },
  { href: "/accounts/cards", label: "Cards", icon: CreditCard },
  { href: "/accounts/statements", label: "Statements", icon: FileCheck },
  { href: "/accounts/coverage", label: "Data coverage", icon: CalendarCheck },
];

export function AccountsNav() {
  return <SectionTabs label="Accounts sections" tabs={TABS} />;
}
