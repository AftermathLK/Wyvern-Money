import type { Metadata } from "next";
import { AiView } from "@/components/rules/ai-view";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getLearningPageData } from "@/lib/data/learning";

export const metadata: Metadata = { title: "AI categorizer" };

export default async function AiPage() {
  const auth = await requireSession();
  const [data, household] = await Promise.all([getLearningPageData(auth), getHousehold(auth.user.householdId)]);
  return <AiView data={data} currency={household.baseCurrency} />;
}
