import { getAuth } from "@/lib/auth/dal";
import { buildPersonalExport } from "@/lib/data/export";

export const dynamic = "force-dynamic";

/**
 * "Export my data" as a JSON download. A read (no state change), so a plain GET: a cross-site
 * page could start the download but never read it.
 */
export async function GET() {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const data = await buildPersonalExport(auth);
  const day = data.exportedAt.slice(0, 10);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="wyvern-money-my-data-${day}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
