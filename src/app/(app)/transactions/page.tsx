import type { Metadata } from "next";
import { isStatusFilter } from "@/components/transactions/rows";
import { TransactionsView } from "@/components/transactions/transactions-view";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getHouseholdMembers } from "@/lib/data/household";
import { todayISO } from "@/lib/dates";
import { refundCounts } from "@/lib/data/refunds";
import { getTransactionsPageData } from "@/lib/data/transactions";

export const metadata: Metadata = { title: "Transactions" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) || null : null;
  // From Data coverage and Reports: open filtered to one account or category (the view checks it is one of yours).
  const account = typeof sp.account === "string" && UUID_RE.test(sp.account) ? sp.account : null;
  const category = typeof sp.category === "string" && UUID_RE.test(sp.category) ? sp.category : null;
  const add = sp.add === "1";
  const filter = isStatusFilter(sp.filter) ? sp.filter : "all";
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const today = todayISO(household.timezone);
  const [data, members, refunds] = await Promise.all([
    getTransactionsPageData(auth, scope, { month, q }),
    getHouseholdMembers(auth),
    refundCounts(auth, scope, today),
  ]);

  return (
    <TransactionsView
      key={`${scope}|${month}|${q ?? ""}|${account ?? ""}|${category ?? ""}|${filter}`}
      data={data}
      members={members.filter((m) => m.isActive).map((m) => ({ id: m.id, displayName: m.displayName, avatarColor: m.avatarColor }))}
      householdDefault={household.defaultSplit ?? {}}
      scope={scope}
      month={month}
      currency={household.baseCurrency}
      query={q}
      initialStatus={filter}
      initialAccountIds={account ? [account] : []}
      initialCategoryId={category ?? undefined}
      initialAdd={add}
      refunds={refunds}
      today={today}
    />
  );
}
