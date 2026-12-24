import { getAuth, getHousehold, getScope } from "@/lib/auth/dal";
import { getCollectiblesSold } from "@/lib/data/collections";
import { getTaxPageData } from "@/lib/data/taxes";
import { todayISO } from "@/lib/dates";
import { defaultTaxYear, parseTaxYear } from "@/lib/finance/tax";
import { collectiblesFileName, collectiblesSoldCsv, taxFileName, taxYearCsv } from "@/lib/finance/tax-csv";

export const dynamic = "force-dynamic";

/**
 * The tax year as CSV: the same rows as the Taxes page, for the viewer's scope (cookie) and the
 * year in the query; `?list=collectibles` gives the year's collectible sales instead. A read, so a
 * plain GET: a cross-site page could start the download but never read it.
 */
export async function GET(req: Request) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const household = await getHousehold(auth.user.householdId);
  const today = todayISO(household.timezone);
  const params = new URL(req.url).searchParams;
  const year = parseTaxYear(params.get("year"), today);
  const scope = await getScope();
  const [body, fileName] =
    params.get("list") === "collectibles"
      ? [collectiblesSoldCsv(await getCollectiblesSold(auth, scope, year)), collectiblesFileName(year)]
      : [taxYearCsv((await getTaxPageData(auth, scope, { year, today, defaultYear: defaultTaxYear(today) })).lines), taxFileName(year)];
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
