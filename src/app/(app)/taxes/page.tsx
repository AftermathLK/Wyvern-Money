import type { Metadata } from "next";
import Link from "next/link";
import { Money } from "@/components/common/money";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { EmptyReport, StatTile } from "@/components/reports/stat-tile";
import { CollectiblesSoldCard } from "@/components/taxes/collectibles-sold";
import { TaxCategorySetup } from "@/components/taxes/tax-category-setup";
import { TaxLinesView } from "@/components/taxes/tax-lines-view";
import { TaxYearFilter } from "@/components/taxes/tax-year-filter";
import { getCollectiblesSold } from "@/lib/data/collections";
import { withheldInYear } from "@/lib/data/paystubs";
import { getTaxPageData } from "@/lib/data/taxes";
import { SCOPE_LABELS } from "@/lib/scope";
import { taxRequest, type TaxSearchParams } from "./request";

export const metadata: Metadata = { title: "Tax year · Taxes" };

export default async function TaxYearPage({ searchParams }: { searchParams: TaxSearchParams }) {
  const r = await taxRequest(searchParams);
  const [d, pay, sold] = await Promise.all([getTaxPageData(r.auth, r.scope, r), withheldInYear(r.auth, r.year), getCollectiblesSold(r.auth, r.scope, r.year)]);
  const exportHref = r.year === r.defaultYear ? "/api/taxes/export" : `/api/taxes/export?year=${r.year}`;

  return (
    <>
      <TaxYearFilter
        year={d.year}
        years={d.years}
        defaultYear={r.defaultYear}
        summary={`${SCOPE_LABELS[r.scope]} · ${d.year}${d.partial ? " so far" : ""}`}
        exportHref={d.lines.length ? exportHref : undefined}
      />

      <OtherCurrencyNote />

      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Income" sub="pay, interest, dividends and more">
            <Money cents={d.totals.income} currency={r.currency} hideCents />
          </StatTile>
          <StatTile
            label="Withheld from your pay"
            sub={pay.count ? `on ${pay.count} ${pay.count === 1 ? "paystub" : "paystubs"} (yours only)` : "add paystubs to see it"}
          >
            {pay.count ? <Money cents={pay.withheld} currency={r.currency} hideCents /> : <span className="text-muted-foreground">—</span>}
          </StatTile>
          <StatTile label="Tax payments" sub="estimated and other payments">
            <Money cents={d.totals.paid} currency={r.currency} hideCents />
          </StatTile>
          <StatTile label="Deductions & credits" sub="what may lower the bill">
            <Money cents={d.totals.deductions} currency={r.currency} hideCents />
          </StatTile>
        </div>

        {d.lines.length ? (
          <TaxLinesView lines={d.lines} totals={d.totals} currency={r.currency} />
        ) : (
          <EmptyReport>
            {d.accountCount
              ? `Nothing on a tax line in ${d.year}${d.partial ? " yet" : ""}. Put categories on tax lines below, or set one on a transaction from its menu.`
              : "No accounts in this view yet: link or add one first."}
          </EmptyReport>
        )}

        {(d.duplicates > 0 || d.retirementRows > 0) && (
          <ul className="grid gap-1 text-xs text-muted-foreground">
            {d.duplicates > 0 && (
              <li>
                {d.duplicates} investment {d.duplicates === 1 ? "payment was" : "payments were"} reported twice by the feed (the
                income and its reinvestment, same day and amount) and counted once.
              </li>
            )}
            {d.retirementRows > 0 && (
              <li>
                {d.retirementRows} {d.retirementRows === 1 ? "transaction" : "transactions"} in retirement accounts left out: income
                there isn&apos;t taxed when it&apos;s earned. Set a tax line on one to count it anyway.
              </li>
            )}
          </ul>
        )}

        <p className="text-xs text-muted-foreground">
          These are the household&apos;s own records, gathered by where you said they belong. Your W-2, 1099 and 1098 forms are what
          you file with; see <Link href="/taxes/paystubs" className="text-primary underline-offset-2 hover:underline">Paystubs</Link> for
          pay before deductions and the tax withheld from it.
        </p>

        {sold.rows.length > 0 && (
          <CollectiblesSoldCard sold={sold} currency={r.currency} exportHref={`/api/taxes/export?list=collectibles&year=${r.year}`} />
        )}

        {d.categories.length > 0 && <TaxCategorySetup categories={d.categories} />}
      </div>
    </>
  );
}
