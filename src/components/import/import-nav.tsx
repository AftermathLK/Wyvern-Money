"use client";

import { FileUp, Mail } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: SectionTab[] = [
  { href: "/import", label: "Files", icon: FileUp, exact: true },
  { href: "/import/email", label: "Email alerts", icon: Mail },
];

export function ImportNav() {
  return <SectionTabs label="Import sections" tabs={TABS} />;
}
