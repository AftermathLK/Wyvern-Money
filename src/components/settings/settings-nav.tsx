"use client";

import { Bell, Database, House, Server, UserRound } from "lucide-react";
import { SectionTabs, type SectionTab } from "@/components/common/section-tabs";

const TABS: (SectionTab & { adminOnly?: boolean })[] = [
  { href: "/settings", label: "Account", icon: UserRound, exact: true },
  { href: "/settings/notifications", label: "Notifications", icon: Bell },
  { href: "/settings/household", label: "Household", icon: House },
  { href: "/settings/data", label: "Data & backup", icon: Database },
  { href: "/settings/system", label: "System", icon: Server, adminOnly: true },
];

export function SettingsNav({ admin }: { admin: boolean }) {
  return <SectionTabs label="Settings sections" tabs={TABS.filter((t) => admin || !t.adminOnly)} />;
}
