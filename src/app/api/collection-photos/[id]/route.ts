import { and, eq } from "drizzle-orm";
import { getAuth } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { collectionPhotos } from "@/lib/db/schema";
import { collectionItemAccess } from "@/lib/data/collections";
import { isUuid, storedFileHeaders } from "@/lib/receipts/format";
import { readReceiptFile } from "@/lib/receipts/store";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "No such photo." }, { status: 404 });

/**
 * A collection photo, for whoever may see its collection (viewer access on its account). Anyone else, another
 * member's personal collection included, gets the same 404 as for an id that doesn't exist.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const [row] = await db
    .select()
    .from(collectionPhotos)
    .where(and(eq(collectionPhotos.id, id), eq(collectionPhotos.householdId, auth.user.householdId)));
  if (!row || !(await collectionItemAccess(auth, row.itemId))) return notFound();
  const bytes = await readReceiptFile(row.householdId, row.id);
  if (!bytes) return Response.json({ error: "The photo's file is missing from the server." }, { status: 410 });

  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(bytes), { headers: storedFileHeaders("image/jpeg", row.fileName, bytes.length, download) });
}
