import type { Metadata } from "next";
import { PayHistoryView } from "@/components/taxes/pay-history-view";
import { getPayHistory } from "@/lib/data/pay-history";
import { taxRequest, type TaxSearchParams } from "../request";

export const metadata: Metadata = { title: "Pay history · Taxes" };

export default async function PayHistoryPage({ searchParams }: { searchParams: TaxSearchParams }) {
  const r = await taxRequest(searchParams);
  return <PayHistoryView data={await getPayHistory(r.auth, r.today)} currency={r.currency} />;
}
