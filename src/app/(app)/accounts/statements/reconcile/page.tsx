import type { Metadata } from "next";
import Link from "next/link";
import { AccountsNav } from "@/components/accounts/accounts-nav";
import { ReconcileView } from "@/components/accounts/reconcile-view";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getReconcileData } from "@/lib/data/statements";
import { todayISO } from "@/lib/dates";

export const metadata: Metadata = { title: "Reconcile a statement" };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReconcilePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await requireSession();
  const params = await searchParams;
  const household = await getHousehold(auth.user.householdId);
  const today = todayISO(household.timezone);
  const accountId = one(params.account);
  const batchId = one(params.batch);
  const data =
    accountId && UUID_RE.test(accountId)
      ? await getReconcileData(
          auth,
          { accountId, periodStart: one(params.start), closingDate: one(params.closing), batchId: batchId && UUID_RE.test(batchId) ? batchId : undefined },
          today,
        )
      : null;

  return (
    <>
      <PageHeader title="Accounts & connections" description="Reconcile a statement" className="mb-4" />
      <AccountsNav />
      {!data ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Unknown account</EmptyTitle>
            <EmptyDescription>Statements can be reconciled for checking, savings, cash and card accounts you can see.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline" size="sm">
              <Link href="/accounts/statements">Back to statements</Link>
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <ReconcileView key={data.account.id} data={data} />
      )}
    </>
  );
}
