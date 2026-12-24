import "server-only";
import { and, count, desc, eq, inArray, isNull, lt, type SQL } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { households, notifications, pushSubscriptions } from "@/lib/db/schema";
import { getAppUrl } from "@/lib/env";
import { FILTER_TYPES, type NotificationFilter } from "@/lib/notify/catalog";
import { defaultPrefs, type NotificationPrefs } from "@/lib/notify/engine";
import { getVapidConfig } from "@/lib/notify/vapid";
import { loggableError } from "@/lib/log-error";

export interface NotificationItem {
  id: string;
  type: string;
  severity: "info" | "success" | "warning" | "critical";
  title: string;
  body: string | null;
  url: string | null;
  readAt: Date | null;
  createdAt: Date;
}

export const PAGE_SIZE = 30;

/** The caller's own notifications only — never anyone else's. */
export async function listNotifications(auth: AuthContext, filter: NotificationFilter, before?: Date) {
  const conds: (SQL | undefined)[] = [eq(notifications.userId, auth.user.id)];
  if (filter === "unread") conds.push(isNull(notifications.readAt));
  else if (filter !== "all") conds.push(inArray(notifications.type, FILTER_TYPES[filter]));
  if (before) conds.push(lt(notifications.createdAt, before));
  const [items, [unread]] = await Promise.all([
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        severity: notifications.severity,
        title: notifications.title,
        body: notifications.body,
        url: notifications.url,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(and(...conds))
      .orderBy(desc(notifications.createdAt))
      .limit(PAGE_SIZE + 1),
    db
      .select({ n: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, auth.user.id), isNull(notifications.readAt))),
  ]);
  return { items: items.slice(0, PAGE_SIZE) as NotificationItem[], hasMore: items.length > PAGE_SIZE, unread: unread?.n ?? 0 };
}

export interface PushDeviceView {
  id: string;
  label: string | null;
  userAgent: string | null;
  /** Push service host (fcm.googleapis.com, web.push.apple.com, …) — never the full endpoint. */
  service: string;
  createdAt: Date;
  lastSuccessAt: Date | null;
  failureCount: number;
  lastError: string | null;
  /** Hash of the endpoint so the browser can recognise "this device" without seeing others' endpoints. */
  endpointTail: string;
}

export interface NotificationSettingsData {
  prefs: NotificationPrefs;
  devices: PushDeviceView[];
  vapidPublicKey: string | null;
  vapidSource: "env" | "generated" | null;
  householdTimezone: string;
  appUrlSecure: boolean;
}

export async function getNotificationSettingsData(auth: AuthContext): Promise<NotificationSettingsData> {
  const [prefRow, subs, household] = await Promise.all([
    db.query.notificationPreferences.findFirst({ where: (p, { eq: e }) => e(p.userId, auth.user.id) }),
    db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, auth.user.id)).orderBy(desc(pushSubscriptions.createdAt)),
    db.query.households.findFirst({ where: eq(households.id, auth.user.householdId), columns: { timezone: true } }),
  ]);
  let vapid: { publicKey: string; source: "env" | "generated" } | null = null;
  try {
    const v = await getVapidConfig();
    vapid = { publicKey: v.publicKey, source: v.source };
  } catch (err) {
    console.error("[push] VAPID unavailable", loggableError(err));
  }
  return {
    prefs: prefRow ?? defaultPrefs(auth.user.id),
    devices: subs.map((s) => {
      let service = "unknown";
      try {
        service = new URL(s.endpoint).host;
      } catch {
        /* keep unknown */
      }
      return {
        id: s.id,
        label: s.deviceLabel,
        userAgent: s.userAgent,
        service,
        createdAt: s.createdAt,
        lastSuccessAt: s.lastSuccessAt,
        failureCount: s.failureCount,
        lastError: s.lastError,
        endpointTail: s.endpoint.slice(-24),
      };
    }),
    vapidPublicKey: vapid?.publicKey ?? null,
    vapidSource: vapid?.source ?? null,
    householdTimezone: household?.timezone ?? "UTC",
    appUrlSecure: getAppUrl().startsWith("https://"),
  };
}

/** Unread first-page for the shell (layout); the drawer refetches through an action. */
export async function getNotificationsForShell(auth: AuthContext) {
  const { items, unread } = await listNotifications(auth, "all");
  return { items: items.slice(0, 20), unread };
}

export const notificationOwnedBy = (auth: AuthContext, id: string) => and(eq(notifications.id, id), eq(notifications.userId, auth.user.id));

