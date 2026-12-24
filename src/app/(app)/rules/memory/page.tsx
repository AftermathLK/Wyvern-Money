import type { Metadata } from "next";
import { MemoryView } from "@/components/rules/memory-view";
import { requireSession } from "@/lib/auth/dal";
import { getLearningPageData } from "@/lib/data/learning";

export const metadata: Metadata = { title: "Merchant memory" };

export default async function MemoryPage() {
  const auth = await requireSession();
  const data = await getLearningPageData(auth);
  return <MemoryView data={data} />;
}
