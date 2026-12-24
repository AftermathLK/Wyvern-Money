import { PageHeader } from "@/components/common/page-header";
import { TaxesNav } from "@/components/taxes/taxes-nav";
import { requireSession } from "@/lib/auth/dal";

export default async function TaxesLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <>
      <PageHeader
        title="Taxes"
        description="Your year's money gathered by tax line, and your paystubs and pay over the years: a head start on filing, not tax advice."
        className="mb-4"
      />
      <TaxesNav />
      {children}
    </>
  );
}
