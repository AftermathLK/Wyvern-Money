import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/common/page-header";
import { RefundsView } from "@/components/transactions/refunds-view";
import { Button } from "@/components/ui/button";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getRefunds } from "@/lib/data/refunds";
import { todayISO } from "@/lib/dates";
import { SCOPE_LABELS } from "@/lib/scope";

export const metadata: Metadata = { title: "Refunds" };

/** Refunds someone is waiting for (reached from Transactions, a charge's menu and the palette; no menu item). */
export default async function RefundsPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const today = todayISO(household.timezone);
  const data = await getRefunds(auth, scope, today);
  return (
    <>
      <Button asChild variant="ghost" size="sm" className="-ml-2 mb-2">
        <Link href="/transactions">
          <ArrowLeft /> Transactions
        </Link>
      </Button>
      <PageHeader title="Refunds" description={`${SCOPE_LABELS[scope]} · money you're expecting back, and the deposits that may be it`} />
      <RefundsView data={data} today={today} />
    </>
  );
}
