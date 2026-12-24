import type { Metadata } from "next";
import { PaystubsView } from "@/components/taxes/paystubs-view";
import { getPaystubsPageData } from "@/lib/data/paystubs";
import { taxRequest, type TaxSearchParams } from "../request";

export const metadata: Metadata = { title: "Paystubs · Taxes" };

export default async function PaystubsPage({ searchParams }: { searchParams: TaxSearchParams }) {
  const r = await taxRequest(searchParams);
  const data = await getPaystubsPageData(r.auth, r);
  return <PaystubsView data={data} currency={r.currency} defaultYear={r.defaultYear} />;
}
