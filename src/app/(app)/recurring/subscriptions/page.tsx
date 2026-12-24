import type { Metadata } from "next";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { SubscriptionsView } from "@/components/recurring/subscriptions-view";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getSubscriptionAudit } from "@/lib/data/subscriptions";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Subscriptions" };

export default async function SubscriptionsPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const today = todayISO(household.timezone);
  const data = await getSubscriptionAudit(auth, scope, today, household.timezone);
  return <SubscriptionsView key={scope} data={data} currency={household.baseCurrency} note={<OtherCurrencyNote />} />;
}
