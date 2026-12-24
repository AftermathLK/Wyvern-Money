import type { ConnectionStatus } from "@/lib/db/schema/enums";

/**
 * Which connections a scheduled sync tries (plain module). One whose provider asked for a new sign-in is tried too: the same
 * answer (401, 402, 403) also comes from an outage at the provider or an unpaid bill, and only a sync can tell that it's over.
 */

/** This long after its last success, a connection asking for a sign-in is tried on every scheduled run: most outages end by then. */
export const SIGN_IN_FRESH_HOURS = 48;
/** After that, once a day: a little under 24 hours, so runs at the same times every day don't miss one. */
export const SIGN_IN_RETRY_HOURS = 20;

export interface ScheduledConnection {
  status: ConnectionStatus;
  /** The person's own switch; unset = on. */
  scheduledSyncEnabled?: boolean;
  /** The last try, whether it worked or not. */
  lastSyncedAt: Date | null;
  lastSuccessAt: Date | null;
}

const within = (at: Date | null, hours: number, now: Date) => at !== null && now.getTime() - at.getTime() < hours * 3_600_000;

export function scheduledSyncDue(c: ScheduledConnection, now: Date): boolean {
  if (c.status === "disabled" || c.scheduledSyncEnabled === false) return false;
  if (c.status !== "reauth_required") return true;
  return within(c.lastSuccessAt, SIGN_IN_FRESH_HOURS, now) || !within(c.lastSyncedAt, SIGN_IN_RETRY_HOURS, now);
}
