import "server-only";
import { eq } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import {
  backupFolderStatus,
  getBackupSchedule,
  isBackupRunning,
  listBackupFiles,
  type BackupFileInfo,
  type BackupFolderStatus,
  type BackupRun,
} from "@/lib/backup/scheduled";
import { jobSchedule, nextRuns } from "@/lib/cron/scheduler";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { backupKeep, cronEnabled } from "@/lib/env";

export interface ScheduledBackupView {
  enabled: boolean;
  setByName: string | null;
  setAt: string | null;
  lastSuccessAt: string | null;
  /** On, but nothing good for over 36 hours (since the last success, or since it was turned on). */
  stale: boolean;
  /** Only for the owner: run details, files and the folder. */
  owner: {
    last: BackupRun | null;
    files: BackupFileInfo[];
    folder: BackupFolderStatus;
    schedule: string;
    timeZone: string;
    nextRun: string | null;
    cronEnabled: boolean;
    keep: { daily: number; weekly: number };
    running: boolean;
  } | null;
}

const STALE_MS = 36 * 60 * 60 * 1000;

/** Scheduled-backup state for Settings → Data & backup. Members see only whether it is on and since when. */
export async function getScheduledBackupView(auth: AuthContext): Promise<ScheduledBackupView> {
  const hid = auth.user.householdId;
  const schedule = await getBackupSchedule(hid);
  let setByName: string | null = null;
  if (schedule) {
    const [u] = await db.select({ name: users.displayName, householdId: users.householdId }).from(users).where(eq(users.id, schedule.setBy));
    setByName = u?.householdId === hid ? u.name : null;
  }
  const base = {
    enabled: !!schedule,
    setByName,
    setAt: schedule?.setAt ?? null,
    lastSuccessAt: schedule?.lastSuccessAt ?? null,
    stale: !!schedule && Date.now() - Date.parse(schedule.lastSuccessAt ?? schedule.setAt) > STALE_MS,
  };
  if (auth.user.role !== "owner") return { ...base, owner: null };
  const [files, folder] = await Promise.all([listBackupFiles(hid), backupFolderStatus()]);
  return {
    ...base,
    owner: {
      last: schedule?.last ?? null,
      files,
      folder,
      schedule: jobSchedule("backups"),
      timeZone: process.env.TZ || "UTC",
      nextRun: nextRuns().backups ?? null,
      cronEnabled: cronEnabled(),
      keep: backupKeep(),
      running: isBackupRunning(hid),
    },
  };
}
