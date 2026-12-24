import { PageHeader } from "@/components/common/page-header";
import { SettingsNav } from "@/components/settings/settings-nav";
import { getHousehold, isAdmin, requireSession } from "@/lib/auth/dal";

/** Where this version's source is. The licence asks for this link: whoever runs a changed version for others points it at their own. */
const SOURCE = "https://github.com/AftermathLK/Wyvern-Money";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  return (
    <>
      <PageHeader title="Settings" description={`${auth.user.displayName} · ${household.name}`} className="mb-4" />
      <SettingsNav admin={isAdmin(auth)} />
      {children}
      <p className="mt-10 text-xs text-muted-foreground">
        Wyvern Money is free software under the AGPL-3.0, without any warranty.{" "}
        <a href="/third-party-notices.txt" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
          Its licence, and those of what it is built with
        </a>
        {" · "}
        <a href={SOURCE} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
          Source code
        </a>
      </p>
    </>
  );
}
