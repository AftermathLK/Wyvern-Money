import type { Metadata } from "next";
import { QuickReview } from "@/components/transactions/quick-review";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getHouseholdMembers } from "@/lib/data/household";
import { getTransactionsPageData } from "@/lib/data/transactions";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Quick review" };

/** Transactions that need review, one at a time (reached from Transactions and Overview; no menu item). */
export default async function QuickReviewPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const [data, members] = await Promise.all([getTransactionsPageData(auth, scope, { month, review: true }), getHouseholdMembers(auth)]);
  return (
    <QuickReview
      key={scope}
      data={data}
      members={members.filter((m) => m.isActive).map((m) => ({ id: m.id, displayName: m.displayName, avatarColor: m.avatarColor }))}
      householdDefault={household.defaultSplit ?? {}}
      scope={scope}
      today={todayISO(household.timezone)}
    />
  );
}
