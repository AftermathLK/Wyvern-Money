import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { PageHeader } from "@/components/common/page-header";
import { ReportsNav } from "@/components/reports/reports-nav";
import { requireSession } from "@/lib/auth/dal";

export default async function ReportsLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <>
      <PageHeader
        title="Reports"
        description="Where the money came from and where it went over time. Transfers between your own accounts aren't counted."
        className="mb-4"
      />
      <ReportsNav />
      <OtherCurrencyNote />
      {children}
    </>
  );
}
