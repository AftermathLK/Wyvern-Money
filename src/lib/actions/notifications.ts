"use server";

import { and, count, eq, isNotNull } from "drizzle-orm";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { notificationPreferences, notifications, pushSubscriptions } from "@/lib/db/schema";
import { listNotifications, notificationOwnedBy } from "@/lib/data/notifications";
import { NOTIFICATION_FILTERS, type NotificationFilter } from "@/lib/notify/catalog";
import { sendDigestNow } from "@/lib/notify/jobs";
import { sendPushToUser } from "@/lib/notify/push";
import { runAction, UserFacingError } from "./result";
import { isAllowedPushEndpoint, UNKNOWN_PUSH_SERVICE } from "@/lib/notify/push-endpoint";

const MAX_DEVICES = 20;
const TEST_COOLDOWN_MS = 10_000;

declare global {
  var __dmPushTestAt: Map<string, number> | undefined;
}

// -------------------------------------------------------------------------------------------------
// Notification center
// -------------------------------------------------------------------------------------------------

const filterSchema = z.enum(NOTIFICATION_FILTERS.map((f) => f.value) as [NotificationFilter, ...NotificationFilter[]]);

export async function fetchNotificationsAction(input: { filter: string; before?: string | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const filter = filterSchema.parse(input.filter);
    const before = input.before ? z.iso.datetime().parse(input.before) : null;
    return listNotifications(auth, filter, before ? new Date(before) : undefined);
  });
}

export async function deleteNotificationAction(id: string) {
  return runAction(async () => {
    const auth = await requireSession();
    await db.delete(notifications).where(notificationOwnedBy(auth, z.uuid().parse(id)));
    revalidatePath("/", "layout");
    return null;
  });
}

export async function clearReadNotificationsAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const removed = await db
      .delete(notifications)
      .where(and(eq(notifications.userId, auth.user.id), isNotNull(notifications.readAt)))
      .returning({ id: notifications.id });
    revalidatePath("/", "layout");
    return removed.length;
  });
}

// -------------------------------------------------------------------------------------------------
// Preferences
// -------------------------------------------------------------------------------------------------

const minutes = z.number().int().min(0).max(1439).nullable();
const prefsSchema = z
  .object({
    inAppEnabled: z.boolean(),
    pushEnabled: z.boolean(),
    quietHoursStart: minutes,
    quietHoursEnd: minutes,
    timezone: z
      .string()
      .trim()
      .max(64)
      .nullable()
      .refine((tz) => {
        if (!tz) return true;
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "Unknown time zone"),
    notifyLargeTransactions: z.boolean(),
    largeTransactionThresholdCents: z.number().int().min(100).max(1_000_000_000),
    notifyBudget: z.boolean(),
    notifyBills: z.boolean(),
    billReminderDays: z.number().int().min(0).max(14),
    notifyLowBalance: z.boolean(),
    lowBalanceThresholdCents: z.number().int().min(0).max(1_000_000_000),
    lowBalanceDays: z.number().int().min(3).max(60),
    notifySubscriptions: z.boolean(),
    notifyFees: z.boolean(),
    notifyRefunds: z.boolean(),
    notifyCollectibles: z.boolean(),
    notifyConnectionErrors: z.boolean(),
    digestFrequency: z.enum(["off", "daily", "weekly", "monthly"]),
    digestHour: z.number().int().min(0).max(23),
  })
  .refine((p) => (p.quietHoursStart === null) === (p.quietHoursEnd === null), "Set both quiet-hours times or neither.");

export async function updateNotificationPrefsAction(input: z.input<typeof prefsSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const p = prefsSchema.parse(input);
    const values = { ...p, timezone: p.timezone || null, updatedAt: new Date() };
    await db
      .insert(notificationPreferences)
      .values({ userId: auth.user.id, ...values })
      .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });
    revalidatePath("/settings/notifications");
    return null;
  });
}

export async function sendDigestNowAction() {
  return runAction(async () => {
    const auth = await requireSession();
    const created = await sendDigestNow(auth.user);
    revalidatePath("/", "layout");
    if (!created) throw new UserFacingError("Nothing to summarize yet — add an account first.");
    return created;
  });
}

// -------------------------------------------------------------------------------------------------
// Push devices
// -------------------------------------------------------------------------------------------------

const subscriptionSchema = z.object({
  endpoint: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .refine(isAllowedPushEndpoint, UNKNOWN_PUSH_SERVICE),
  keys: z.object({ p256dh: z.string().min(16).max(256), auth: z.string().min(8).max(128) }),
  deviceLabel: z.string().trim().max(60).optional(),
});

/**
 * Register this browser for push. An endpoint belongs to one browser profile: if someone else
 * signed in on it before, the subscription moves to whoever is signed in now.
 */
export async function subscribePushAction(input: z.input<typeof subscriptionSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const s = subscriptionSchema.parse(input);
    const ua = (await headers()).get("user-agent")?.slice(0, 300) ?? null;
    const existing = await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, s.endpoint) });
    if (!existing) {
      const [{ n }] = await db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, auth.user.id));
      if (n >= MAX_DEVICES) throw new UserFacingError(`You already have ${MAX_DEVICES} devices. Remove one first.`);
    }
    const values = {
      userId: auth.user.id,
      p256dh: s.keys.p256dh,
      auth: s.keys.auth,
      deviceLabel: s.deviceLabel || existing?.deviceLabel || null,
      userAgent: ua,
      failureCount: 0,
      lastError: null,
      updatedAt: new Date(),
    };
    const [row] = await db
      .insert(pushSubscriptions)
      .values({ endpoint: s.endpoint, ...values })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values })
      .returning({ id: pushSubscriptions.id });
    revalidatePath("/settings/notifications");
    return { id: row.id };
  });
}

/** This browser stops receiving pushes (also called on sign-out). Only removes the caller's own row. */
export async function unsubscribePushAction(input: { endpoint: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const endpoint = z.string().max(2048).parse(input.endpoint);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, auth.user.id)));
    revalidatePath("/settings/notifications");
    return null;
  });
}

export async function removePushDeviceAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, z.uuid().parse(input.id)), eq(pushSubscriptions.userId, auth.user.id)));
    revalidatePath("/settings/notifications");
    return null;
  });
}

export async function renamePushDeviceAction(input: { id: string; label: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const label = z.string().trim().min(1, "Give the device a name.").max(60).parse(input.label);
    const res = await db
      .update(pushSubscriptions)
      .set({ deviceLabel: label, updatedAt: new Date() })
      .where(and(eq(pushSubscriptions.id, z.uuid().parse(input.id)), eq(pushSubscriptions.userId, auth.user.id)))
      .returning({ id: pushSubscriptions.id });
    if (!res.length) throw new UserFacingError("Device not found.");
    revalidatePath("/settings/notifications");
    return null;
  });
}

/** Push a test to one device or all of mine, and report what each push service answered. */
export async function sendTestNotificationAction(input: { subscriptionId?: string | null } = {}) {
  return runAction(async () => {
    const auth = await requireSession();
    const map = (globalThis.__dmPushTestAt ??= new Map());
    const last = map.get(auth.user.id) ?? 0;
    if (Date.now() - last < TEST_COOLDOWN_MS) throw new UserFacingError("Give it a few seconds before sending another test.");
    map.set(auth.user.id, Date.now());

    const subscriptionId = input.subscriptionId ? z.uuid().parse(input.subscriptionId) : null;
    const [row] = await db
      .insert(notifications)
      .values({
        householdId: auth.user.householdId,
        userId: auth.user.id,
        type: "system",
        severity: "success",
        title: "Test notification",
        body: "Push notifications are working on this device.",
        url: "/settings/notifications",
      })
      .returning({ id: notifications.id });
    const report = await sendPushToUser(
      auth.user.id,
      { title: "Wyvern Money test", body: "Push notifications are working on this device.", url: "/settings/notifications", tag: "test", notificationId: row.id },
      subscriptionId ? { subscriptionIds: [subscriptionId] } : {},
    );
    if (report.sent) await db.update(notifications).set({ pushedAt: new Date() }).where(eq(notifications.id, row.id));
    revalidatePath("/", "layout");
    return report;
  });
}
