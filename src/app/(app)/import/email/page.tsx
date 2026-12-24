import type { Metadata } from "next";
import { EmailAlertsView } from "@/components/import/email-alerts-view";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getEmailAlertsPageData } from "@/lib/data/email";

export const metadata: Metadata = { title: "Email alerts · Import" };

export default async function EmailAlertsPage() {
  const auth = await requireSession();
  const [data, household] = await Promise.all([getEmailAlertsPageData(auth), getHousehold(auth.user.householdId)]);
  return <EmailAlertsView data={data} currency={household.baseCurrency} />;
}
