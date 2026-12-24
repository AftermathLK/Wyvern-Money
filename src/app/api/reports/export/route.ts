import { getAuth, getHousehold, getScope, getSelectedMonth } from "@/lib/auth/dal";
import { getCashFlowReport, getCategoryReport, getFeeReport, getMerchantDetail, getMerchantReport, getYoyReport } from "@/lib/data/report-pages";
import { todayISO } from "@/lib/dates";
import { cashFlowCsv, categoryCsv, feesCsv, merchantDetailCsv, merchantsCsv, reportFileName, yoyCsv } from "@/lib/finance/report-csv";
import { parseFlowView, parseReportPeriod } from "@/lib/finance/reports";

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
 * A report as CSV: the same figures as the page, for the viewer's scope and month (cookies) and the
 * page's own choices (query). A read, so a plain GET: a cross-site page could start the download
 * but never read it.
 */
export async function GET(req: Request) {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: "Not signed in" }, { status: 401 });
  const url = new URL(req.url);
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const today = todayISO(household.timezone);
  const period = parseReportPeriod(url.searchParams.get("period"));
  const view = parseFlowView(url.searchParams.get("view"));
  const q = { period, month, today };

  switch (url.searchParams.get("report")) {
    case "cash-flow": {
      const d = await getCashFlowReport(auth, scope, q);
      return csv(cashFlowCsv(d.report), reportFileName("cash-flow", d.range.from, d.range.to));
    }
    case "categories": {
      const d = await getCategoryReport(auth, scope, { ...q, view });
      return csv(categoryCsv(d.matrix), reportFileName(`categories-${view}`, d.range.from, d.range.to));
    }
    case "year-over-year": {
      const yoyView = view === "income" ? "income" : "spending";
      const d = await getYoyReport(auth, scope, {
        month,
        today,
        view: yoyView,
      });
      return csv(yoyCsv(d.comparison, d.window.year), reportFileName(`year-over-year-${yoyView}`, d.window.thisFrom, d.window.thisTo));
    }
    case "merchants": {
      const d = await getMerchantReport(auth, scope, q);
      return csv(merchantsCsv(d.rows), reportFileName("merchants", d.range.from, d.range.to));
    }
    case "merchant": {
      const key = url.searchParams.get("merchant")?.slice(0, 200);
      const d = key ? await getMerchantDetail(auth, scope, { ...q, key }) : null;
      if (!d) return Response.json({ error: "Nothing from this merchant in this period." }, { status: 404 });
      const items = d.items.map((it) => ({
        date: it.date,
        payee: it.payee,
        account: it.accountName,
        category: it.categoryLabel,
        amountCents: it.amountCents,
      }));
      return csv(merchantDetailCsv(items), reportFileName("merchant", d.range.from, d.range.to));
    }
    case "fees": {
      const d = await getFeeReport(auth, scope, q);
      const items = d.items.map((it) => ({ ...it, account: it.accountName }));
      return csv(feesCsv(items), reportFileName("fees", d.range.from, d.range.to));
    }
    default:
      return Response.json({ error: "Unknown report." }, { status: 400 });
  }
}
