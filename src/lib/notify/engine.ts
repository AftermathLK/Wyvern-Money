import { and, count, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  accountMembers,
  accounts,
  households,
  notificationPreferences,
  notifications,
  pushSubscriptions,
  users,
  type NotificationType,
} from "@/lib/db/schema";
import { inQuietWindow } from "./catalog";
import { sendPushToUser, type PushReport } from "./push";

/**
 * Notification engine: preference gating, owner/shared routing, quiet hours and push delivery.
 * In-app rows are idempotent per (user, dedupe key); only freshly inserted rows are pushed, so
 * overlapping job runs can never double-notify. Cron-safe.
 */

export type NotificationPrefs = typeof notificationPreferences.$inferSelect;
type Severity = "info" | "success" | "warning" | "critical";

/** Mirrors the column defaults in `notification_preferences` for users who never saved prefs. */
export function defaultPrefs(userId: string): NotificationPrefs {
  return {
    userId,
    inAppEnabled: true,
    pushEnabled: true,
    quietHoursStart: null,
    quietHoursEnd: null,
    timezone: null,
    notifyLargeTransactions: true,
    largeTransactionThresholdCents: 50000,
    notifyBudget: true,
    notifyBills: true,
    billReminderDays: 3,
    notifyConnectionErrors: true,
    notifyLowBalance: true,
    lowBalanceThresholdCents: 10000,
    lowBalanceDays: 14,
    notifySubscriptions: true,
    notifyFees: true,
    notifyRefunds: true,
    notifyCollectibles: true,
    digestFrequency: "weekly",
    digestHour: 8,
    updatedAt: new Date(0),
  };
}

export async function loadPrefs(userIds: string[]): Promise<Map<string, NotificationPrefs>> {
  const map = new Map<string, NotificationPrefs>();
  if (!userIds.length) return map;
  const rows = await db.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, userIds));
  for (const id of userIds) map.set(id, defaultPrefs(id));
  for (const r of rows) map.set(r.userId, r);
  return map;
}

// -------------------------------------------------------------------------------------------------
// Local clock (quiet hours, digest hour)
// -------------------------------------------------------------------------------------------------

export interface LocalClock {
  date: string;
  hour: number;
  minute: number;
  day: number;
}

export function localClock(timeZone: string, at = new Date()): LocalClock {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    day: Number(get("day")),
  };
}

export function prefsTimezone(p: NotificationPrefs, householdTz: string): string {
  return p.timezone?.trim() || householdTz || process.env.TZ || "UTC";
}

export function isQuietNow(p: NotificationPrefs, householdTz: string, at = new Date()): boolean {
  const c = localClock(prefsTimezone(p, householdTz), at);
  return inQuietWindow(c.hour * 60 + c.minute, p.quietHoursStart, p.quietHoursEnd);
}

// -------------------------------------------------------------------------------------------------
// Routing
// -------------------------------------------------------------------------------------------------

/**
 * Who hears about an account: a personal account → its owner only; a shared account → every
 * active member with a membership row (owner, editor, viewer). Archived accounts → nobody.
 */
export async function accountAudiences(accountIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!accountIds.length) return out;
  const rows = await db
    .select({ accountId: accounts.id, userId: accountMembers.userId, level: accountMembers.accessLevel, visibility: accounts.visibility })
    .from(accounts)
    .innerJoin(accountMembers, eq(accountMembers.accountId, accounts.id))
    .innerJoin(users, and(eq(users.id, accountMembers.userId), eq(users.isActive, true), eq(users.householdId, accounts.householdId)))
    .where(and(inArray(accounts.id, [...new Set(accountIds)]), eq(accounts.isArchived, false)));
  for (const r of rows) {
    if (r.visibility === "personal" && r.level !== "owner") continue;
    const list = out.get(r.accountId) ?? [];
    list.push(r.userId);
    out.set(r.accountId, list);
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// notify()
// -------------------------------------------------------------------------------------------------

export type PrefGate =
  | "notifyLargeTransactions"
  | "notifyBudget"
  | "notifyBills"
  | "notifyLowBalance"
  | "notifySubscriptions"
  | "notifyFees"
  | "notifyRefunds"
  | "notifyCollectibles"
  | "notifyConnectionErrors";

export interface NotifyInput {
  householdId: string;
  /** Candidate recipients, already routed by the caller (never from a client). */
  userIds: string[];
  type: NotificationType;
  severity?: Severity;
  title: string;
  body?: string | null;
  url?: string | null;
  data?: Record<string, unknown>;
  /** Unique per user; repeated runs with the same key are no-ops. */
  dedupeKey?: string;
  /** Preference toggle that must be on; omit for security/system notices. */
  gate?: PrefGate;
  /** Extra per-recipient condition (e.g. the user's own large-transaction threshold). */
  filter?: (prefs: NotificationPrefs) => boolean;
  /** Security notices are pushed even during quiet hours. */
  bypassQuietHours?: boolean;
}

export interface NotifyResult {
  created: number;
  pushed: number;
  held: number;
}

export async function notify(input: NotifyInput): Promise<NotifyResult> {
  const result: NotifyResult = { created: 0, pushed: 0, held: 0 };
  const candidateIds = [...new Set(input.userIds)];
  if (!candidateIds.length) return result;

  const [recipients, household] = await Promise.all([
    db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, candidateIds), eq(users.householdId, input.householdId), eq(users.isActive, true))),
    db.query.households.findFirst({ where: eq(households.id, input.householdId), columns: { timezone: true } }),
  ]);
  const ids = recipients.map((r) => r.id);
  const prefs = await loadPrefs(ids);
  const now = new Date();

  const allowed = ids.filter((id) => {
    const p = prefs.get(id)!;
    if (input.gate && !p[input.gate]) return false;
    return !input.filter || input.filter(p);
  });
  if (!allowed.length) return result;

  const inserted = await db
    .insert(notifications)
    .values(
      allowed.map((userId) => ({
        householdId: input.householdId,
        userId,
        type: input.type,
        severity: input.severity ?? "info",
        title: input.title.slice(0, 200),
        body: input.body?.slice(0, 1000) ?? null,
        url: input.url ?? null,
        data: input.data ?? null,
        dedupeKey: input.dedupeKey ?? null,
        // In-app turned off: keep the row (history, dedupe, push tracking) but never badge it.
        readAt: prefs.get(userId)!.inAppEnabled ? null : now,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: notifications.id, userId: notifications.userId });
  result.created = inserted.length;
  if (!inserted.length) return result;

  const pushUsers = inserted.filter((n) => prefs.get(n.userId)!.pushEnabled);
  if (!pushUsers.length) return result;
  const devices = await db
    .select({ userId: pushSubscriptions.userId, n: count() })
    .from(pushSubscriptions)
    .where(inArray(pushSubscriptions.userId, pushUsers.map((n) => n.userId)))
    .groupBy(pushSubscriptions.userId);
  const hasDevice = new Set(devices.filter((d) => d.n > 0).map((d) => d.userId));
  const tz = household?.timezone ?? "UTC";

  for (const n of pushUsers) {
    if (!hasDevice.has(n.userId)) continue;
    if (!input.bypassQuietHours && isQuietNow(prefs.get(n.userId)!, tz, now)) {
      await db.update(notifications).set({ pushPending: true }).where(eq(notifications.id, n.id));
      result.held++;
      continue;
    }
    const report = await sendPushToUser(n.userId, {
      title: input.title,
      body: input.body,
      url: input.url,
      tag: input.dedupeKey ?? input.type,
      severity: input.severity,
      notificationId: n.id,
    });
    if (report.sent > 0) {
      await db.update(notifications).set({ pushedAt: new Date() }).where(eq(notifications.id, n.id));
      result.pushed++;
    }
    await tellRemovedDevices(input.householdId, n.userId, report);
  }
  return result;
}

/** A device dropped while sending stops getting alerts: its person is told, in the app and on their other devices. */
async function tellRemovedDevices(householdId: string, userId: string, report: PushReport): Promise<void> {
  for (const r of report.results) {
    if (!r.removed) continue;
    await notify({
      householdId,
      userIds: [userId],
      type: "system",
      severity: "warning",
      title: `${r.deviceLabel ?? "One of your devices"} no longer gets alerts`,
      body: "Its push service stopped accepting them. To get them again, open Wyvern Money on it and turn push on in Settings → Notifications.",
      url: "/settings/notifications",
      dedupeKey: `push-removed:${r.subscriptionId}`,
    });
  }
}

/**
 * Deliver pushes held back by quiet hours once a user's window ends: one push as-is, several as a
 * single summary that opens the notification drawer. Holds older than a day are dropped, and a deactivated person's (the
 * in-app rows stay).
 */
export async function flushHeldPushes(): Promise<{ users: number; pushed: number; dropped: number }> {
  const out = { users: 0, pushed: 0, dropped: 0 };
  const stale = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const dropped = await db
    .update(notifications)
    .set({ pushPending: false })
    .where(
      and(
        eq(notifications.pushPending, true),
        or(lt(notifications.createdAt, stale), sql`not exists (select 1 from users u where u.id = ${notifications.userId} and u.is_active)`),
      ),
    )
    .returning({ id: notifications.id });
  out.dropped = dropped.length;

  const held = await db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      householdId: notifications.householdId,
      title: notifications.title,
      body: notifications.body,
      url: notifications.url,
      type: notifications.type,
      severity: notifications.severity,
      dedupeKey: notifications.dedupeKey,
    })
    .from(notifications)
    .where(eq(notifications.pushPending, true))
    .orderBy(notifications.createdAt);
  if (!held.length) return out;

  const byUser = new Map<string, typeof held>();
  for (const h of held) byUser.set(h.userId, [...(byUser.get(h.userId) ?? []), h]);
  const prefs = await loadPrefs([...byUser.keys()]);
  const tzRows = await db
    .select({ id: households.id, timezone: households.timezone })
    .from(households)
    .where(inArray(households.id, [...new Set(held.map((h) => h.householdId))]));
  const tzOf = new Map(tzRows.map((r) => [r.id, r.timezone]));

  for (const [userId, items] of byUser) {
    const p = prefs.get(userId)!;
    if (isQuietNow(p, tzOf.get(items[0].householdId) ?? "UTC")) continue;
    out.users++;
    const ids = items.map((i) => i.id);
    await db.update(notifications).set({ pushPending: false }).where(inArray(notifications.id, ids));
    if (!p.pushEnabled) continue;
    const payload =
      items.length === 1
        ? { title: items[0].title, body: items[0].body, url: items[0].url, tag: items[0].dedupeKey ?? items[0].type, severity: items[0].severity }
        : {
            title: `${items.length} notifications during quiet hours`,
            body: items
              .slice(0, 3)
              .map((i) => i.title)
              .join(" · ")
              .concat(items.length > 3 ? ` · +${items.length - 3} more` : ""),
            url: "/overview#notifications",
            tag: "quiet-hours-summary",
          };
    const report = await sendPushToUser(userId, payload);
    if (report.sent > 0) {
      await db.update(notifications).set({ pushedAt: new Date() }).where(inArray(notifications.id, ids));
      out.pushed++;
    }
    await tellRemovedDevices(items[0].householdId, userId, report);
  }
  return out;
}
