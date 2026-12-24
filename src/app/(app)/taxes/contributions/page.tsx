import type { Metadata } from "next";
import { ContributionsView } from "@/components/taxes/contributions-view";
import { getContributionsPageData } from "@/lib/data/contributions";
import { taxRequest, type TaxSearchParams } from "../request";

export const metadata: Metadata = { title: "401(k) & HSA · Taxes" };

export default async function ContributionsPage({ searchParams }: { searchParams: TaxSearchParams }) {
  const r = await taxRequest(searchParams);
  const { year } = await searchParams;
  return <ContributionsView {...await getContributionsPageData(r.auth, r.today)} currency={r.currency} year={typeof year === "string" ? Number(year) : null} />;
}
