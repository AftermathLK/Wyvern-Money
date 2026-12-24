import type { Metadata } from "next";
import { ImportWizard } from "@/components/import/import-wizard";
import { requireSession } from "@/lib/auth/dal";
import { getImportPageData } from "@/lib/data/imports";

export const metadata: Metadata = { title: "Import" };

export default async function ImportPage() {
  const auth = await requireSession();
  const data = await getImportPageData(auth);
  return <ImportWizard data={data} />;
}
