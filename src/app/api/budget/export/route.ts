import { getAuth, getHousehold, getScope, getSelectedMonth } from "@/lib/auth/dal";
import { getBudgetMonth, getBudgetYear } from "@/lib/data/budget";
import { todayISO } from "@/lib/dates";
import { budgetFileName, budgetMonthCsv, budgetYearCsv } from "@/lib/finance/budget-csv";

export const dynamic = "force-dynamic";

function csv(body: string, fileName: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * The budget as CSV for the viewer's scope and month (cookies): `?period=month` is the Budget page, `?period=year`
 * Budget → Year. A read, so a plain GET: a cross-site page could start the download but never read it.
 */
export async function GET(req: Request) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const period = new URL(req.url).searchParams.get("period");

  if (period === "year") {
    const y = await getBudgetYear(auth, scope, month);
    return csv(budgetYearCsv(y), budgetFileName(String(y.year)));
  }
  if (period === "month" || period === null) {
    const b = await getBudgetMonth(auth, scope, month, todayISO(household.timezone));
    return csv(
      budgetMonthCsv({
        rows: b.groups.flatMap((g) =>
          g.rows.map((r) => ({
            group: g.name,
            category: r.name,
            kind: r.kind,
            budgeted: r.budgeted,
            used: r.used,
            carryIn: r.carryIn,
            available: r.available,
          })),
        ),
        ...b.unbudgeted,
      }),
      budgetFileName(month),
    );
  }
  return Response.json({ error: "Unknown period." }, { status: 400 });
}
