"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth/dal";
import { confirmBackupPassword } from "@/lib/auth/reauth";
import { noteBackupFailure, TOO_MANY_BACKUP_FAILURES, tooManyBackupFailures } from "@/lib/backup/attempts";
import { BACKUP_PASSPHRASE_MIN } from "@/lib/backup/constants";
import { deleteBackupSchedule, getBackupSchedule, runHouseholdBackup, saveBackupSchedule, type BackupRun } from "@/lib/backup/scheduled";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { notify } from "@/lib/notify/engine";
import { runAction, UserFacingError } from "./result";
import { loggableError } from "@/lib/log-error";

const g = globalThis as unknown as { __dmBackupNowAt?: Map<string, number> };
const lastManualRun: Map<string, number> = (g.__dmBackupNowAt ??= new Map());

async function tellMembers(householdId: string, ownerId: string, title: string, body: string) {
  const members = await db.select({ id: users.id }).from(users).where(eq(users.householdId, householdId));
  await notify({
    householdId,
    userIds: members.map((m) => m.id).filter((id) => id !== ownerId),
    type: "security",
    severity: "info",
    title,
    body,
    url: "/settings/data#backup",
  }).catch((err) => console.error("[backup] member notification failed", loggableError(err)));
}

async function requireOwner() {
  const auth = await requireSession();
  if (auth.user.role !== "owner") throw new UserFacingError("Only the household owner can change household backups.");
  return auth;
}

const scheduleSchema = z.object({
  passphrase: z.string().min(BACKUP_PASSPHRASE_MIN).max(1024),
  password: z.string().min(1).max(1024),
  code: z.string().trim().max(64).optional(),
});

/**
 * Owner only: turn nightly backups on (or replace their passphrase), then make the first backup
 * right away so a folder or permission problem shows up now rather than at 3 a.m. Takes the
 * owner's password: the stored passphrase opens every future backup.
 */
export async function saveBackupScheduleAction(input: z.input<typeof scheduleSchema>) {
  return runAction(async (): Promise<{ run: BackupRun }> => {
    const auth = await requireOwner();
    if (tooManyBackupFailures(auth.user.id)) throw new UserFacingError(TOO_MANY_BACKUP_FAILURES);
    const parsed = scheduleSchema.safeParse(input);
    if (!parsed.success) throw new UserFacingError(`Enter your password and a passphrase of at least ${BACKUP_PASSPHRASE_MIN} characters.`);
    const refused = await confirmBackupPassword(auth.user.id, parsed.data);
    if (refused) {
      noteBackupFailure(auth.user.id);
      throw new UserFacingError(refused);
    }
    const hid = auth.user.householdId;
    const wasOn = !!(await getBackupSchedule(hid));
    await saveBackupSchedule(hid, auth.user.id, parsed.data.passphrase);
    const name = auth.user.displayName;
    await tellMembers(
      hid,
      auth.user.id,
      wasOn ? "Household backup passphrase changed" : "Nightly household backups turned on",
      wasOn
        ? `${name} set a new passphrase for the nightly household backups. Backups made from now on open with it.`
        : `${name} turned on nightly encrypted backups of the whole household, personal accounts included. They are saved on the server and open only with ${name}’s backup passphrase.`,
    );
    lastManualRun.set(hid, Date.now());
    const run = await runHouseholdBackup(hid, "manual");
    revalidatePath("/settings/data");
    return { run };
  });
}

/** Owner only: stop nightly backups and forget the stored passphrase. Files already saved stay. */
export async function deleteBackupScheduleAction() {
  return runAction(async () => {
    const auth = await requireOwner();
    const hid = auth.user.householdId;
    if (!(await getBackupSchedule(hid))) return null;
    await deleteBackupSchedule(hid);
    await tellMembers(
      hid,
      auth.user.id,
      "Nightly household backups turned off",
      `${auth.user.displayName} turned off the nightly household backups. Backups already saved on the server stay there.`,
    );
    revalidatePath("/settings/data");
    return null;
  });
}

/** Owner only: one backup now, kept and pruned like the nightly ones. */
export async function runBackupNowAction() {
  return runAction(async (): Promise<BackupRun> => {
    const auth = await requireOwner();
    const hid = auth.user.householdId;
    if (!(await getBackupSchedule(hid))) throw new UserFacingError("Turn on nightly backups first.");
    if (Date.now() - (lastManualRun.get(hid) ?? 0) < 15_000) throw new UserFacingError("A backup was just made — give it a moment.");
    lastManualRun.set(hid, Date.now());
    const run = await runHouseholdBackup(hid, "manual");
    revalidatePath("/settings/data");
    return run;
  });
}
