import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { AiAccessCard } from "@/components/settings/ai-access-card";
import { ExportMyDataCard, HouseholdBackupCard } from "@/components/settings/backup-cards";
import { ImportHistoryCard, ImportProfilesCard } from "@/components/settings/data-cards";
import { ScheduledBackupCard } from "@/components/settings/scheduled-backup-card";
import { requireSession } from "@/lib/auth/dal";
import { getScheduledBackupView } from "@/lib/data/backup";
import { getHouseholdOwnerName } from "@/lib/data/household";
import { listImportBatches, listImportProfiles } from "@/lib/data/imports";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { listOwnAiTokens } from "@/lib/mcp/auth";

export const metadata: Metadata = { title: "Data & backup · Settings" };

export default async function DataSettingsPage() {
  const auth = await requireSession();
  const isOwner = auth.user.role === "owner";
  const [batches, profiles, ownerName, scheduled, aiTokens, me] = await Promise.all([
    listImportBatches(auth),
    listImportProfiles(auth),
    isOwner ? Promise.resolve(null) : getHouseholdOwnerName(auth),
    getScheduledBackupView(auth),
    listOwnAiTokens(auth),
    db.query.users.findFirst({ where: eq(users.id, auth.user.id), columns: { totpEnabled: true, passwordHash: true } }),
  ]);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="grid content-start gap-6">
        <ImportHistoryCard batches={batches} />
        <ImportProfilesCard profiles={profiles} />
      </div>
      <div className="grid content-start gap-6" id="backup">
        <ScheduledBackupCard view={scheduled} twoFactor={!!me?.totpEnabled} />
        <HouseholdBackupCard isOwner={isOwner} ownerName={ownerName} twoFactor={!!me?.totpEnabled} />
        <ExportMyDataCard />
        <AiAccessCard tokens={aiTokens} hasPassword={!!me?.passwordHash} twoFactor={!!me?.totpEnabled} />
      </div>
    </div>
  );
}
