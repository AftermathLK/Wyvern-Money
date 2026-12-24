import { PageHeader } from "@/components/common/page-header";
import { RulesNav } from "@/components/rules/rules-nav";
import { requireSession } from "@/lib/auth/dal";

export default async function RulesLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return (
    <>
      <PageHeader
        title="Rules & Learning"
        description="How new transactions get their payee and category: your rules first, then what Wyvern Money has learned, then (optionally) AI."
        className="mb-4"
      />
      <RulesNav />
      {children}
    </>
  );
}
