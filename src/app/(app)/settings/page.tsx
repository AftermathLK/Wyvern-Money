import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { PasswordCard, ProfileCard, SessionsCard } from "@/components/settings/account-cards";
import { PasskeysCard } from "@/components/settings/passkeys-card";
import { TwoFactorCard } from "@/components/settings/two-factor-card";
import { requireSession } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { getPasskeys, getSecurityData } from "@/lib/data/settings";

export const metadata: Metadata = { title: "Settings" };

export default async function AccountSettingsPage() {
  const auth = await requireSession();
  const [security, me, myPasskeys] = await Promise.all([
    getSecurityData(auth),
    db.query.users.findFirst({ where: eq(users.id, auth.user.id), columns: { totpEnabled: true, totpRecoveryCodes: true, passwordHash: true } }),
    getPasskeys(auth),
  ]);
  const recoveryRemaining = (me?.totpRecoveryCodes ?? []).filter((c) => !c.usedAt).length;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="grid content-start gap-6">
        <ProfileCard displayName={auth.user.displayName} email={auth.user.email} />
        <PasswordCard twoFactor={!!me?.totpEnabled} />
      </div>
      <div id="security" className="grid scroll-mt-20 content-start gap-6">
        <TwoFactorCard enabled={!!me?.totpEnabled} recoveryRemaining={recoveryRemaining} />
        <PasskeysCard passkeys={myPasskeys} hasPassword={!!me?.passwordHash} twoFactor={!!me?.totpEnabled} />
        <SessionsCard sessions={security.sessions} />
      </div>
    </div>
  );
}
