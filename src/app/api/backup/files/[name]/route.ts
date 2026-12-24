import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { getAuth } from "@/lib/auth/dal";
import { backupFilePath } from "@/lib/backup/scheduled";

export const dynamic = "force-dynamic";

/**
 * Owner only: download one of the household's scheduled backups. The file is already encrypted with
 * the stored passphrase, which this never reveals; the name must be one of this household's backups.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  if (auth.user.role !== "owner") return Response.json({ error: "Only the household owner can download backups." }, { status: 403 });
  const { name } = await params;
  const file = await backupFilePath(auth.user.householdId, name);
  if (!file) return Response.json({ error: "No such backup." }, { status: 404 });
  const body = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
  return new Response(body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Content-Length": String(file.bytes),
      "Cache-Control": "no-store",
    },
  });
}
