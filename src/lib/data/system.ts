import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { accessibleAccountIdsQuery, type AuthContext } from "@/lib/auth/access";
import { JOB_NAMES, jobSchedule, jobStatusFor, nextRuns, onlyOnePerson, readJobStatuses, type JobName, type JobStatus } from "@/lib/cron/scheduler";
import { db } from "@/lib/db";
import { transactionReceipts, transactions } from "@/lib/db/schema";
import { cronEnabled, getAppUrl } from "@/lib/env";
import { getVapidConfig, vapidSubject } from "@/lib/notify/vapid";
import { receiptsFolderStatus } from "@/lib/receipts/store";
import pkg from "../../../package.json";

export interface JobView {
  name: JobName;
  label: string;
  description: string;
  schedule: string;
  nextRun: string | null;
  status: JobStatus | null;
}

const JOB_INFO: Record<JobName, { label: string; description: string }> = {
  "provider-sync": { label: "Bank sync", description: "Refreshes every active connection (SYNC_CRON)." },
  snapshots: { label: "Balance snapshots", description: "Records daily balances for net-worth history (SNAPSHOT_CRON)." },
  quotes: { label: "Market quotes", description: "Refreshes cached prices for holdings (QUOTES_CRON)." },
  "collectible-prices": {
    label: "Collection prices",
    description: "Daily market prices for collection items linked to one (Pokémon via TCGdex, Magic via Scryfall, metals from the quotes) and the worths that follow them.",
  },
  "property-values": {
    label: "Home values",
    description: "Monthly RentCast estimate for property accounts set to update themselves (checked daily; uses the household's key and cap).",
  },
  notifications: { label: "Alerts", description: "Large transactions, budget thresholds, pushes held by quiet hours (NOTIFY_CRON)." },
  digests: { label: "Digests & reminders", description: "Hourly: each person's daily routine at their digest hour (bill reminders, low-balance warnings, digests), plus a budget sweep." },
  housekeeping: { label: "Housekeeping", description: "Removes expired sessions, old login attempts, stale invites, and receipt files nothing uses any more (after 30 days)." },
  backups: { label: "Household backups", description: "Encrypted backup to the server’s backup folder for each household that turned it on (BACKUP_CRON)." },
  "email-alerts": { label: "Bank alert emails", description: "Reads each person's alerts inbox and records what their bank alerts say (EMAIL_CRON)." },
};

export async function getSystemStatus() {
  const [alone, statuses, migrations] = await Promise.all([
    onlyOnePerson(),
    readJobStatuses(),
    db
      .execute<{ n: string; latest: string | null }>(sql`select count(*)::text as n, max(created_at)::text as latest from drizzle.__drizzle_migrations`)
      .catch(() => [] as { n: string; latest: string | null }[]),
  ]);
  const next = nextRuns();
  const jobs: JobView[] = JOB_NAMES.map((name) => ({
    name,
    ...JOB_INFO[name],
    schedule: jobSchedule(name),
    nextRun: next[name] ?? null,
    status: statuses[name] ? jobStatusFor(alone, statuses[name]) : null,
  }));
  let vapid: { source: "env" | "generated"; publicKey: string } | null = null;
  try {
    const v = await getVapidConfig();
    vapid = { source: v.source, publicKey: v.publicKey };
  } catch {
    vapid = null;
  }
  const appUrl = getAppUrl();
  return {
    jobs,
    schedulerRunning: (globalThis.__wyvernCron?.length ?? 0) > 0,
    cronEnabled: cronEnabled(),
    timezone: process.env.TZ || "UTC",
    vapid,
    vapidSubject: vapidSubject(),
    app: {
      version: pkg.version,
      node: process.version,
      appUrl,
      appUrlSecure: appUrl.startsWith("https://"),
      migrations: Number(migrations[0]?.n ?? 0),
    },
  };
}

export type SystemStatus = Awaited<ReturnType<typeof getSystemStatus>>;

/** The receipts folder (instance-wide) and how much of it the receipts take that the caller can open: never anyone else's. */
export async function getReceiptsUsage(auth: AuthContext) {
  const [folder, [usage]] = await Promise.all([
    receiptsFolderStatus(),
    db
      .select({ count: sql<number>`count(*)::int`, bytes: sql<string>`coalesce(sum(${transactionReceipts.sizeBytes}), 0)::text` })
      .from(transactionReceipts)
      .innerJoin(transactions, eq(transactions.id, transactionReceipts.transactionId))
      .where(inArray(transactions.accountId, accessibleAccountIdsQuery(auth, "all", { includeArchived: true }))),
  ]);
  return { folder, count: usage?.count ?? 0, bytes: Number(usage?.bytes ?? 0) };
}
