import { PageHeader } from "@/components/common/page-header";
import { ImportNav } from "@/components/import/import-nav";
import { requireSession } from "@/lib/auth/dal";

export default async function ImportLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <>
      <PageHeader
        title="Import"
        description="Bring in history from bank exports (CSV) or PDF statements, backfill daily balances, or record a card's bank alert emails."
        className="mb-4"
      />
      <ImportNav />
      {children}
    </>
  );
}
