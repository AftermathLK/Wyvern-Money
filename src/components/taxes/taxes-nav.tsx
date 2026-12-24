"use client";

import { FileText, PiggyBank, ReceiptText, TrendingUp } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/taxes", label: "Tax year", icon: ReceiptText, exact: true },
  { href: "/taxes/paystubs", label: "Paystubs", icon: FileText },
  { href: "/taxes/pay-history", label: "Pay history", icon: TrendingUp },
  { href: "/taxes/contributions", label: "401(k) & HSA", icon: PiggyBank },
];

export function TaxesNav() {
  return <SectionTabs label="Tax sections" tabs={TABS} />;
}
