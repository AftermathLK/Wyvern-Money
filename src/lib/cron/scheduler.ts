/**
 * In-process background jobs (node-cron). Started once from `src/instrumentation.ts` on the Node
 * runtime. Single app container by design — no Redis, no queues, no extra workers.
 */
import { eq, lt, sql } from "drizzle-orm";
import { schedule, validate, type ScheduledTask } from "node-cron";
import { pruneLoginAttempts } from "@/lib/auth/rate-limit";
import { runScheduledBackups } from "@/lib/backup/scheduled";
import { runEmailAlertsJob } from "@/lib/email/ingest";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { households, inviteTokens, sessions, systemSettings, users } from "@/lib/db/schema";
import { cronEnabled, cronExpression } from "@/lib/env";
import { runCollectiblePriceJob } from "@/lib/market/collectibles";
import { refreshQuotes } from "@/lib/market/quotes";
import { runDigestJob, runNotificationsJob } from "@/lib/notify/jobs";
import { PartlyFailed } from "@/lib/notify/steps";
import { runPropertyValueJob } from "@/lib/property/valuation";
import { sweepReceiptFiles } from "@/lib/receipts/store";
import { ensureVapidKeys } from "@/lib/notify/vapid";
import { rebuildHouseholdDerivedBalances } from "@/lib/finance/balance-history";
import { dropLeftPending } from "@/lib/finance/merge";
import { captureMissingSnapshots } from "@/lib/providers/snapshots";
import { runScheduledSyncs, SCHEDULED_RETRY_DELAY_MS, willRetry } from "@/lib/providers/sync-engine";
import { loggableError } from "@/lib/log-error";

declare global {
  var __wyvernCron: ScheduledTask[] | undefined;
}

export const JOB_NAMES = ["provider-sync", "snapshots", "quotes", "collectible-prices", "property-values", "notifications", "digests", "housekeeping", "backups", "email-alerts"] as const;
export type JobName = (typeof JOB_NAMES)[number];

export interface JobStatus {
  lastStartedAt: string;
  lastFinishedAt: string | null;
  durationMs: number | null;
  ok: boolean;
  /** What it did, over everyone's things: only for the log and for someone who has the server to themselves (`jobStatusFor`). */
  summary: string | null;
  error: string | null;
}

/** A run as an admin may hear of it: when it ran and whether it worked. How much it did would tell them what the others have. */
export const jobStatusFor = (alone: boolean, status: JobStatus): JobStatus => (alone ? status : { ...status, summary: null });

/** Only one person has ever had an account on this server, so nothing it says is about anybody else. */
export async function onlyOnePerson(): Promise<boolean> {
  return (await db.select({ id: users.id }).from(users).limit(2)).length < 2;
}

const STATUS_KEY = "cron_status";

/** Persist the outcome of a run (Settings → Background jobs reads it). */
async function recordStatus(name: string, status: JobStatus) {
  const value = { [name]: status };
  await db
    .insert(systemSettings)
    .values({ key: STATUS_KEY, value })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: sql`${systemSettings.value} || ${JSON.stringify(value)}::jsonb`, updatedAt: new Date() },
    });
}

export async function readJobStatuses(): Promise<Record<string, JobStatus>> {
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, STATUS_KEY) });
  return (row?.value as Record<string, JobStatus> | undefined) ?? {};
}

function log(msg: string, ...rest: unknown[]) {
  console.log(`[cron] ${msg}`, ...rest);
}

// Cron and manual runs share a single in-flight result in this process.
const jobsGlobal = globalThis as typeof globalThis & { __dmJobs?: Map<JobName, Promise<JobStatus>> };
const activeJobs = (jobsGlobal.__dmJobs ??= new Map());
export function runJob(name: JobName): Promise<JobStatus> {
  const running = activeJobs.get(name);
  if (running) return running;
  const run = Promise.resolve().then(() => runOnce(name)).finally(() => activeJobs.delete(name));
  activeJobs.set(name, run);
  return run;
}

async function runOnce(name: JobName): Promise<JobStatus> {
  const fn = JOBS[name];
  const started = Date.now();
  const status: JobStatus = { lastStartedAt: new Date(started).toISOString(), lastFinishedAt: null, durationMs: null, ok: false, summary: null, error: null };
  try {
    const summary = await fn();
    status.ok = true;
    status.summary = summary || null;
    log(`${name} finished in ${Date.now() - started} ms${summary ? ` — ${summary}` : ""}`);
  } catch (err) {
    status.error = (loggableError(err).message ?? String(err)).slice(0, 500);
    if (err instanceof PartlyFailed) {
      status.summary = err.summary;
      log(`${name}: ${err.summary}`);
    }
    console.error(`[cron] ${name} failed`, loggableError(err));
  }
  status.lastFinishedAt = new Date().toISOString();
  status.durationMs = Date.now() - started;
  await recordStatus(name, status).catch((err) => console.error("[cron] could not record job status", loggableError(err)));
  return status;
}

async function runProviderSyncJob() {
  const results = await runScheduledSyncs();
  const errors = results.filter((r) => r.status === "error").length;
  const retrying = results.filter(willRetry).length;
  const retryNote = retrying ? `, ${retrying} unreachable (retrying in ${SCHEDULED_RETRY_DELAY_MS / 60_000} min)` : "";
  return `${results.length} connection(s), ${errors} error(s)${retryNote}`;
}

async function runSnapshotJob() {
  const rows = await db.select({ id: households.id, timezone: households.timezone }).from(households);
  let written = 0;
  let derived = 0;
  for (const h of rows) {
    written += await captureMissingSnapshots(db, h.id, todayISO(h.timezone));
    derived += await rebuildHouseholdDerivedBalances(db, h.id);
  }
  return `${written} account snapshot(s) captured, ${derived} day(s) of balance history worked out from transactions`;
}

async function runQuotesJob() {
  const r = await refreshQuotes();
  if (!r.requested) return "no investments to price";
  const notListed = r.notListed.length ? `, ${r.notListed.length} not on Yahoo` : "";
  return `${r.updated.length}/${r.requested} updated, ${r.failed.length} failed${notListed}, ${r.skippedFresh} fresh, ${r.historyUpdated} price histories`;
}

async function runCollectiblesJob() {
  const r = await runCollectiblePriceJob();
  if (!r.items) return "no items follow a market price";
  return `${r.cards} card(s): ${r.fetched} priced, ${r.current} already priced today, ${r.failed} failed; ${r.metals} metal(s); ${r.recorded} worth(s) recorded in ${r.collections} collection(s)`;
}

async function runHousekeepingJob() {
  const expired = await db.delete(sessions).where(lt(sessions.expiresAt, new Date())).returning({ id: sessions.id });
  await pruneLoginAttempts(30);
  // Used or expired invites are kept a week for the audit trail, then removed.
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  await db.delete(inviteTokens).where(lt(inviteTokens.expiresAt, weekAgo));
  const pending = await dropLeftPending(db);
  const receipts = await sweepReceiptFiles();
  const swept = receipts.removed + receipts.partial ? `, ${receipts.removed} unused receipt file(s) and ${receipts.partial} unfinished upload(s) removed` : "";
  return `${expired.length} expired session(s) removed${swept}${pending ? `, ${pending} pending charge(s) of removed connections dropped` : ""}`;
}

const JOBS: Record<JobName, () => Promise<string>> = {
  "provider-sync": runProviderSyncJob,
  snapshots: runSnapshotJob,
  quotes: runQuotesJob,
  "collectible-prices": runCollectiblesJob,
  "property-values": () => runPropertyValueJob(db),
  notifications: runNotificationsJob,
  digests: runDigestJob,
  housekeeping: runHousekeepingJob,
  backups: runScheduledBackups,
  "email-alerts": runEmailAlertsJob,
};

export function jobSchedule(name: JobName): string {
  switch (name) {
    case "provider-sync":
      return cronExpression("SYNC_CRON");
    case "snapshots":
      return cronExpression("SNAPSHOT_CRON");
    case "quotes":
      return cronExpression("QUOTES_CRON");
    case "collectible-prices":
      // Once a day, in the evening (US time) after the metal futures settle.
      return "50 22 * * *";
    case "property-values":
      // Daily, but each property is looked up only once its estimate is a month old.
      return "40 6 * * *";
    case "notifications":
      return cronExpression("NOTIFY_CRON");
    case "digests":
      return "5 * * * *";
    case "housekeeping":
      return "17 * * * *";
    case "backups":
      return cronExpression("BACKUP_CRON");
    case "email-alerts":
      return cronExpression("EMAIL_CRON");
  }
}

/** Next run per job from the live node-cron tasks (null when the scheduler is off). */
export function nextRuns(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const t of globalThis.__wyvernCron ?? []) {
    if (t.name) out[t.name] = t.getNextRun()?.toISOString() ?? null;
  }
  return out;
}

export function startScheduler() {
  if (globalThis.__wyvernCron) return;
  void ensureVapidKeys();
  if (!cronEnabled()) {
    log("CRON_ENABLED=false — background jobs are disabled");
    globalThis.__wyvernCron = [];
    return;
  }
  const tz = process.env.TZ || "UTC";
  const tasks: ScheduledTask[] = [];
  for (const name of JOB_NAMES) {
    const expr = jobSchedule(name);
    if (!validate(expr)) {
      console.error(`[cron] invalid expression for ${name}: "${expr}" — job not scheduled`);
      continue;
    }
    tasks.push(schedule(expr, () => runJob(name), { name, timezone: tz, noOverlap: true }));
    log(`scheduled ${name} (${expr}, ${tz})`);
  }
  globalThis.__wyvernCron = tasks;
}
