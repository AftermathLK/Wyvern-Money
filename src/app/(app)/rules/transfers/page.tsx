import type { Metadata } from "next";
import { TransfersView } from "@/components/rules/transfers-view";
import { requireSession } from "@/lib/auth/dal";
import { getTransfersPageData } from "@/lib/data/transfers";

export const metadata: Metadata = { title: "Transfers" };

export default async function TransfersPage() {
  const auth = await requireSession();
  const data = await getTransfersPageData(auth);
  return <TransfersView data={data} />;
}
