import { and, eq, inArray, sql } from "drizzle-orm";
import { sendNotification, WebPushError } from "web-push";
import { db } from "@/lib/db";
import { pushSubscriptions } from "@/lib/db/schema";
import { giveUpOnDevice, isAllowedPushEndpoint, pushEnded, pushFailureText, refusesDevice, UNKNOWN_PUSH_SERVICE } from "./push-endpoint";
import { getVapidConfig } from "./vapid";

/**
 * Web Push delivery to every registered device of a user. Endpoints that answer 404/410 are gone
 * for good and are deleted. `failure_count` counts only refusals of the device itself (`refusesDevice`): it is dropped when
 * they go on (`giveUpOnDevice`). An outage, here or at the push service, never costs a device its registration. Cron-safe.
 */

const PUSH_TIMEOUT_MS = 10_000;

export interface PushPayload {
  title: string;
  body?: string | null;
  url?: string | null;
  /** Same tag = the OS replaces the previous notification instead of stacking. */
  tag?: string;
  severity?: "info" | "success" | "warning" | "critical";
  notificationId?: string;
}

export interface DeviceResult {
  subscriptionId: string;
  deviceLabel: string | null;
  ok: boolean;
  /** HTTP status from the push service, when there was one. */
  status?: number;
  removed?: boolean;
  error?: string;
}

export interface PushReport {
  devices: number;
  sent: number;
  failed: number;
  removed: number;
  results: DeviceResult[];
}

/** A failure by its HTTP status only: the push service's body and the error's text are never kept or shown. */
function errorMessage(err: unknown): { status?: number; message: string } {
  const status = err instanceof WebPushError && Number.isInteger(err.statusCode) && err.statusCode > 0 ? err.statusCode : undefined;
  return { status, message: pushFailureText(status) };
}

/** To each of a person's devices. A deactivated person's stay as they are and get nothing. */
export async function sendPushToUser(userId: string, payload: PushPayload, opts: { subscriptionIds?: string[] } = {}): Promise<PushReport> {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        opts.subscriptionIds?.length ? inArray(pushSubscriptions.id, opts.subscriptionIds) : undefined,
        sql`exists (select 1 from users u where u.id = ${pushSubscriptions.userId} and u.is_active)`,
      ),
    );
  const report: PushReport = { devices: subs.length, sent: 0, failed: 0, removed: 0, results: [] };
  if (!subs.length) return report;

  const vapid = await getVapidConfig();
  const body = JSON.stringify({
    title: payload.title,
    body: payload.body ?? "",
    url: payload.url ?? "/overview",
    tag: payload.tag,
    id: payload.notificationId,
  });

  await Promise.all(
    subs.map(async (s) => {
      // Saved before endpoints were checked: never posted to, and removed (it can't work).
      if (!isAllowedPushEndpoint(s.endpoint)) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
        report.failed++;
        report.removed++;
        report.results.push({ subscriptionId: s.id, deviceLabel: s.deviceLabel, ok: false, removed: true, error: UNKNOWN_PUSH_SERVICE });
        return;
      }
      try {
        await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
          TTL: 60 * 60 * 24,
          urgency: payload.severity === "critical" ? "high" : "normal",
          timeout: PUSH_TIMEOUT_MS,
        });
        report.sent++;
        report.results.push({ subscriptionId: s.id, deviceLabel: s.deviceLabel, ok: true, status: 201 });
        await db
          .update(pushSubscriptions)
          .set({ lastSuccessAt: new Date(), failureCount: 0, lastError: null })
          .where(eq(pushSubscriptions.id, s.id));
      } catch (err) {
        const { status, message } = errorMessage(err);
        report.failed++;
        const refused = refusesDevice(status);
        const worked = new Date(Math.max(s.lastSuccessAt?.getTime() ?? 0, s.updatedAt.getTime()));
        const removed = pushEnded(status) || (refused && giveUpOnDevice(s.failureCount + 1, worked, new Date()));
        if (removed) {
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
          report.removed++;
        } else {
          await db
            .update(pushSubscriptions)
            .set({ ...(refused ? { failureCount: sql`${pushSubscriptions.failureCount} + 1` } : {}), lastError: status ? `HTTP ${status}: ${message}` : message })
            .where(eq(pushSubscriptions.id, s.id));
        }
        report.results.push({ subscriptionId: s.id, deviceLabel: s.deviceLabel, ok: false, status, removed, error: message });
      }
    }),
  );
  return report;
}
