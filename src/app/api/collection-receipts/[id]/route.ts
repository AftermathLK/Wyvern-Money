import { getAuth } from "@/lib/auth/dal";
import { collectionReceiptAccess } from "@/lib/data/collections";
import { isUuid, storedFileHeaders } from "@/lib/receipts/format";
import { readReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "No such receipt." }, { status: 404 });

/**
 * A collection cost receipt, for whoever may see its collection (viewer access on its account). Anyone else, another
 * member's personal collection included, gets the same 404 as for an id that doesn't exist.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const access = await collectionReceiptAccess(auth, id);
  if (!access) return notFound();
  const row = access.receipt;
  const bytes = await readReceiptFile(row.householdId, row.id);
  if (!bytes) return Response.json({ error: "The receipt's file is missing from the server." }, { status: 410 });

  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(bytes), { headers: storedFileHeaders(row.contentType, row.fileName, bytes.length, download) });
}
