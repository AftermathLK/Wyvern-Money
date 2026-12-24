import type { Metadata } from "next";
import { CategoriesView } from "@/components/budget/categories-view";
import { requireSession } from "@/lib/auth/dal";
import { getCategoriesPageData } from "@/lib/data/categories";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage() {
  const auth = await requireSession();
  const data = await getCategoriesPageData(auth);
  return <CategoriesView groups={data.groups} />;
}
