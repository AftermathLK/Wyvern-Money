import { and, eq } from "drizzle-orm";
import { AuthorizationError, getAuth, requireTransactionAccess } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { transactionReceipts } from "@/lib/db/schema";
import { isUuid, storedFileHeaders } from "@/lib/receipts/format";
import { readReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "No such receipt." }, { status: 404 });

/**
 * A receipt's file, for whoever may see its transaction (viewer access on its account). Anyone else,
 * another member's personal account included, gets the same 404 as for an id that doesn't exist.
 * `?download=1` saves it instead of showing it.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const [row] = await db
    .select()
    .from(transactionReceipts)
    .where(and(eq(transactionReceipts.id, id), eq(transactionReceipts.householdId, auth.user.householdId)));
  if (!row) return notFound();
  try {
    await requireTransactionAccess(auth, row.transactionId, "viewer");
  } catch (err) {
    if (err instanceof AuthorizationError) return notFound();
    throw err;
  }
  const bytes = await readReceiptFile(row.householdId, row.id);
  if (!bytes) return Response.json({ error: "The receipt's file is missing from the server." }, { status: 410 });

  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(bytes), { headers: storedFileHeaders(row.contentType, row.fileName, bytes.length, download) });
}
