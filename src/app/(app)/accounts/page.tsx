import type { Metadata } from "next";
import { AccountsView } from "@/components/accounts/accounts-view";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { getHousehold, getScope, isAdmin, requireSession } from "@/lib/auth/dal";
import { getAccountsPageData } from "@/lib/data/accounts";
import { getHouseholdMembers } from "@/lib/data/household";

export const metadata: Metadata = { title: "Accounts" };

export default async function AccountsPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const [data, members] = await Promise.all([
    getAccountsPageData(auth, scope, household.timezone),
    getHouseholdMembers(auth),
  ]);

  return (
    <AccountsView
      data={data}
      members={members.filter((m) => m.isActive).map((m) => ({ id: m.id, displayName: m.displayName, avatarColor: m.avatarColor }))}
      me={auth.user.id}
      isAdmin={isAdmin(auth)}
      scope={scope}
      currency={household.baseCurrency}
      note={<OtherCurrencyNote />}
    />
  );
}
