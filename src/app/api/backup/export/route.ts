import { z } from "zod";
import { getAuth } from "@/lib/auth/dal";
import { confirmBackupPassword } from "@/lib/auth/reauth";
import { noteBackupFailure, TOO_MANY_BACKUP_FAILURES, tooManyBackupFailures } from "@/lib/backup/attempts";
import { UNREADABLE_HEADER } from "@/lib/backup/constants";
import { BACKUP_PASSPHRASE_MIN } from "@/lib/backup/format";
import { buildHouseholdBackup } from "@/lib/backup/household";
import { isSameOrigin } from "@/lib/http/same-origin";
import { loggableError } from "@/lib/log-error";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  passphrase: z.string().min(BACKUP_PASSPHRASE_MIN).max(1024),
  password: z.string().min(1).max(1024),
  code: z.string().trim().max(64).optional(),
});
const busy = globalThis as unknown as { __dmBackupExport?: boolean };

/**
 * Owner only: the encrypted whole-household backup file. It opens with the passphrase alone, anywhere,
 * so making one takes the owner's password, and a code with 2FA on (a hijacked session must not be enough).
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return Response.json({ error: "Bad origin" }, { status: 403 });
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  if (auth.user.role !== "owner") return Response.json({ error: "Only the household owner can make backups." }, { status: 403 });
  if (tooManyBackupFailures(auth.user.id)) return Response.json({ error: TOO_MANY_BACKUP_FAILURES }, { status: 429 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: `Enter your password and a passphrase of at least ${BACKUP_PASSPHRASE_MIN} characters.` }, { status: 400 });
  }
  const refused = await confirmBackupPassword(auth.user.id, parsed.data);
  if (refused) {
    noteBackupFailure(auth.user.id);
    return Response.json({ error: refused }, { status: 400 });
  }
  if (busy.__dmBackupExport) return Response.json({ error: "A backup is already being made. Try again in a moment." }, { status: 429 });

  busy.__dmBackupExport = true;
  try {
    const { file, fileName, unreadable } = await buildHouseholdBackup(auth, parsed.data.passphrase);
    return new Response(file as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Content-Length": String(file.length),
        "Cache-Control": "no-store",
        ...(unreadable.length ? { [UNREADABLE_HEADER]: encodeURIComponent(JSON.stringify(unreadable)) } : {}),
      },
    });
  } catch (err) {
    console.error("[backup] export failed", loggableError(err));
    return Response.json({ error: "The backup couldn’t be made. Check the server log." }, { status: 500 });
  } finally {
    busy.__dmBackupExport = false;
  }
}
