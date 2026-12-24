import type { Metadata } from "next";
import { NotificationPrefsCard } from "@/components/settings/notification-prefs-card";
import { PushDevicesCard } from "@/components/settings/push-devices-card";
import { getHousehold, requireSession } from "@/lib/auth/dal";
import { getNotificationSettingsData } from "@/lib/data/notifications";

export const metadata: Metadata = { title: "Notifications · Settings" };

export default async function NotificationSettingsPage() {
  const auth = await requireSession();
  const [data, household] = await Promise.all([getNotificationSettingsData(auth), getHousehold(auth.user.householdId)]);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <NotificationPrefsCard prefs={data.prefs} householdTimezone={data.householdTimezone} currency={household.baseCurrency} />
      <div className="grid content-start gap-6">
        <PushDevicesCard devices={data.devices} vapidPublicKey={data.vapidPublicKey} pushEnabled={data.prefs.pushEnabled} />
      </div>
    </div>
  );
}
