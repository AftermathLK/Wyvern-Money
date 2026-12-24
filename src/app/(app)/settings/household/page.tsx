import type { Metadata } from "next";
import { MembersCard, SplitRatioCard, TrustedProxyCard } from "@/components/settings/household-cards";
import { CurrencyCard } from "@/components/settings/currency-card";
import { GradingCard } from "@/components/settings/grading-card";
import { InvitesCard } from "@/components/settings/invites-card";
import { PaperlessCard } from "@/components/settings/paperless-card";
import { ValuationCard } from "@/components/settings/valuation-card";
import { getHousehold, isAdmin, requireSession } from "@/lib/auth/dal";
import { getHouseholdMembers } from "@/lib/data/household";
import { listPendingInvites } from "@/lib/data/invites";
import { getSecurityData } from "@/lib/data/settings";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { psaUsage } from "@/lib/market/psa";
import { valuationUsage } from "@/lib/property/valuation";

export const metadata: Metadata = { title: "Household · Settings" };

export default async function HouseholdSettingsPage() {
  const auth = await requireSession();
  const admin = isAdmin(auth);
  const household = await getHousehold(auth.user.householdId);
  const [members, security, invites, valuation, psa] = await Promise.all([
    getHouseholdMembers(auth),
    getSecurityData(auth),
    admin ? listPendingInvites(auth) : Promise.resolve([]),
    valuationUsage(db, auth.user.householdId, todayISO(household.timezone).slice(0, 7)),
    psaUsage(auth.user.householdId),
  ]);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="grid content-start gap-6">
        <MembersCard members={members} meId={auth.user.id} myRole={auth.user.role} />
        {admin && <InvitesCard invites={invites} canInviteAdmin={auth.user.role === "owner"} />}
      </div>
      <div className="grid content-start gap-6">
        <CurrencyCard key={household.baseCurrency} currency={household.baseCurrency} canEdit={admin} />
        <SplitRatioCard members={members} shares={household.defaultSplit ?? {}} canEdit={admin} />
        <TrustedProxyCard
          enabled={security.trustedProxy.enabled}
          secretConfigured={security.trustedProxy.secretConfigured}
          header={security.trustedProxy.header}
          headerProblem={security.trustedProxy.headerProblem}
          canEdit={auth.user.role === "owner"}
          twoFactor={auth.user.totpEnabled}
        />
        <ValuationCard usage={valuation} canEdit={admin} />
        <GradingCard usage={psa} canEdit={admin} />
        <PaperlessCard addresses={household.paperlessAddresses} canEdit={admin} />
      </div>
    </div>
  );
}
