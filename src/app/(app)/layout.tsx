import { cookies } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { SIDEBAR_COOKIE } from "@/lib/auth/constants";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getNotificationsForShell } from "@/lib/data/notifications";
import { currentMonth } from "@/lib/dates";

export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month, notifications, cookieStore] = await Promise.all([
    getScope(),
    getSelectedMonth(household.timezone),
    getNotificationsForShell(auth),
    cookies(),
  ]);

  return (
    <AppShell
      user={{
        displayName: auth.user.displayName,
        email: auth.user.email,
        role: auth.user.role,
        avatarColor: auth.user.avatarColor,
        totpEnabled: auth.user.totpEnabled,
      }}
      household={{ name: household.name, isDemo: household.isDemo }}
      scope={scope}
      month={month}
      currentMonth={currentMonth(household.timezone)}
      notifications={notifications}
      sidebarCollapsed={cookieStore.get(SIDEBAR_COOKIE)?.value === "collapsed"}
    >
      {children}
    </AppShell>
  );
}
