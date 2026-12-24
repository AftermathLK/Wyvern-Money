import { z } from "zod";
import { getAuth } from "@/lib/auth/dal";
import { noteBackupFailure, TOO_MANY_BACKUP_FAILURES, tooManyBackupFailures } from "@/lib/backup/attempts";
import { BackupFormatError, MAX_BACKUP_BYTES } from "@/lib/backup/format";
import { inspectHouseholdBackup, restoreHouseholdBackup } from "@/lib/backup/household";
import { confirmBackupPassword } from "@/lib/auth/reauth";
import { isSameOrigin } from "@/lib/http/same-origin";
import { loggableError } from "@/lib/log-error";

export const dynamic = "force-dynamic";
// Restores can take a while on a big household.
export const maxDuration = 300;

const fieldsSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("inspect"), passphrase: z.string().min(1).max(1024) }),
  z.object({
    mode: z.literal("restore"),
    passphrase: z.string().min(1).max(1024),
    password: z.string().min(1).max(1024),
    code: z.string().trim().max(64).optional(),
    confirm: z.literal("RESTORE"),
  }),
]);

const g = globalThis as unknown as { __dmRestoreBusy?: boolean };

/**
 * Owner only. `inspect` decrypts the uploaded backup and describes it without changing anything;
 * `restore` (password + typed RESTORE) replaces the household with it in one transaction.
 * Excluded from the proxy matcher so large uploads aren't buffered twice.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  if (auth.user.role !== "owner") return Response.json({ error: "Only the household owner can restore backups." }, { status: 403 });

  const length = Number(req.headers.get("content-length"));
  if (!length) return Response.json({ error: "Choose a backup file." }, { status: 411 });
  if (length > MAX_BACKUP_BYTES + 64 * 1024) return Response.json({ error: "That file is larger than any backup this server accepts." }, { status: 413 });
  if (tooManyBackupFailures(auth.user.id)) return Response.json({ error: TOO_MANY_BACKUP_FAILURES }, { status: 429 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const fields = fieldsSchema.safeParse({
    mode: form?.get("mode"),
    passphrase: form?.get("passphrase"),
    password: form?.get("password") ?? undefined,
    code: form?.get("code") ?? undefined,
    confirm: form?.get("confirm") ?? undefined,
  });
  if (!(file instanceof File) || !file.size) return Response.json({ error: "Choose a backup file." }, { status: 400 });
  if (!fields.success) return Response.json({ error: "Fill in every field (type RESTORE to confirm)." }, { status: 400 });
  // The header is the client's word for the size: the bytes themselves are checked again.
  if (file.size > MAX_BACKUP_BYTES) return Response.json({ error: "That file is larger than any backup this server accepts." }, { status: 413 });
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length > MAX_BACKUP_BYTES) return Response.json({ error: "That file is larger than any backup this server accepts." }, { status: 413 });
  const fail = (status: number, error: string) => {
    noteBackupFailure(auth.user.id);
    return Response.json({ error }, { status });
  };

  try {
    if (fields.data.mode === "inspect") {
      return Response.json({ summary: await inspectHouseholdBackup(auth, bytes, fields.data.passphrase) });
    }

    const refused = await confirmBackupPassword(auth.user.id, fields.data);
    if (refused) return fail(400, refused);
    if (g.__dmRestoreBusy) return Response.json({ error: "A restore is already running." }, { status: 429 });
    g.__dmRestoreBusy = true;
    try {
      const summary = await restoreHouseholdBackup(auth, bytes, fields.data.passphrase);
      return Response.json({ summary, restored: true });
    } finally {
      g.__dmRestoreBusy = false;
    }
  } catch (err) {
    if (err instanceof BackupFormatError) return fail(400, err.message);
    console.error("[backup] restore failed", loggableError(err));
    return Response.json(
      { error: "The restore failed and nothing was changed. The server log has the details." },
      { status: 500 },
    );
  }
}
