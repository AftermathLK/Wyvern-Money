import { Download } from "lucide-react";
import Link from "next/link";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import type { CollectiblesSold } from "@/lib/data/collections";
import { formatDateLong } from "@/lib/dates";
import type { SaleTotals } from "@/lib/finance/collections";

/** What it sold for less selling costs, with the two parts beneath when there were costs. */
function Proceeds({ t, currency }: { t: Pick<SaleTotals, "proceeds" | "sellingCosts">; currency: string }) {
  return (
    <>
      <Money cents={t.proceeds - t.sellingCosts} currency={currency} />
      {t.sellingCosts > 0 && (
        <div className="text-xs font-normal whitespace-nowrap text-muted-foreground">
          <Money cents={t.proceeds} currency={currency} className="text-xs" /> − <Money cents={t.sellingCosts} currency={currency} className="text-xs" />
        </div>
      )}
    </>
  );
}

/** What was paid plus its other costs (grading, shipping, tax), with the two parts beneath when there were any. */
function Basis({ t, currency }: { t: Pick<SaleTotals, "cost" | "otherCosts" | "basis">; currency: string }) {
  return (
    <>
      <Money cents={t.basis} currency={currency} />
      {t.otherCosts > 0 && (
        <div className="text-xs font-normal whitespace-nowrap text-muted-foreground">
          <Money cents={t.cost} currency={currency} className="text-xs" /> + <Money cents={t.otherCosts} currency={currency} className="text-xs" />
        </div>
      )}
    </>
  );
}

/** Proceeds and cost on one line, for widths where their columns are hidden. */
function NarrowFigures({ t, currency }: { t: Pick<SaleTotals, "proceeds" | "sellingCosts" | "basis">; currency: string }) {
  return (
    <div className="text-xs font-normal text-muted-foreground @xl:hidden">
      Proceeds <Money cents={t.proceeds - t.sellingCosts} currency={currency} className="text-xs" /> · cost{" "}
      <Money cents={t.basis} currency={currency} className="text-xs" />
    </div>
  );
}

function TotalRow({ label, t, currency }: { label: string; t: SaleTotals; currency: string }) {
  return (
    <tr className="border-t border-hairline align-top font-medium">
      <td className="px-4 py-2">
        {label}
        <NarrowFigures t={t} currency={currency} />
      </td>
      <td className="hidden px-3 py-2 @2xl:table-cell" />
      <td className="hidden px-3 py-2 text-right @xl:table-cell">
        <Proceeds t={t} currency={currency} />
      </td>
      <td className="hidden px-3 py-2 text-right @xl:table-cell">
        <Basis t={t} currency={currency} />
      </td>
      <td className="px-4 py-2 text-right">
        <Money cents={t.gain} currency={currency} tone="flow" signDisplay="exceptZero" />
      </td>
    </tr>
  );
}

/** The year's collectible sales, held a year or less apart from held over a year (Investments → Collections). */
export function CollectiblesSoldCard({ sold, currency, exportHref }: { sold: CollectiblesSold; currency: string; exportHref: string }) {
  const groups = [
    { label: "Held a year or less", rows: sold.rows.filter((r) => !r.longTerm), totals: sold.short },
    { label: "Held over a year", rows: sold.rows.filter((r) => r.longTerm), totals: sold.long },
  ].filter((g) => g.rows.length);
  return (
    <section className="rounded-xl border border-hairline bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
        <div>
          <h2 className="text-sm font-semibold">Collectibles sold</h2>
          <p className="text-xs text-muted-foreground">
            {sold.all.count} {sold.all.count === 1 ? "sale" : "sales"} in {sold.year}, from{" "}
            <Link href="/investments/collections" className="underline-offset-2 hover:underline">
              Collections
            </Link>
          </p>
        </div>
        <Button asChild size="sm" variant="outline">
          <a href={exportHref} download>
            <Download /> CSV
          </a>
        </Button>
      </div>
      <div className="@container">
        <table className="w-full text-sm">
          <thead className="border-t border-hairline text-xs text-muted-foreground">
            <tr>
              <th className="w-full px-4 py-2 text-left font-medium">Item</th>
              <th className="hidden px-3 py-2 text-left font-medium @2xl:table-cell">Bought → sold</th>
              <th className="hidden px-3 py-2 text-right font-medium @xl:table-cell">Proceeds</th>
              <th className="hidden px-3 py-2 text-right font-medium @xl:table-cell">Cost</th>
              <th className="px-4 py-2 text-right font-medium">Gain</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.label}>
              {/* Cells shaped like the columns: spanning hidden ones would make the browser add empty columns. */}
              <tr className="border-t border-hairline bg-muted/30 text-xs text-muted-foreground">
                <th scope="rowgroup" className="px-4 py-1.5 text-left font-medium">
                  {g.label}
                </th>
                <td className="hidden @2xl:table-cell" />
                <td className="hidden @xl:table-cell" />
                <td className="hidden @xl:table-cell" />
                <td />
              </tr>
              {g.rows.map((r, i) => (
                <tr key={`${r.item.name}-${r.soldOn}-${i}`} className="border-t border-hairline align-top">
                  <td className="max-w-0 px-4 py-2">
                    <div className="truncate">
                      {r.item.name}
                      {r.item.quantity > 1 && <span className="num ml-1.5 text-xs text-muted-foreground">× {r.item.quantity}</span>}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{[r.item.setName, r.item.grade, r.item.collection].filter(Boolean).join(" · ")}</div>
                    <NarrowFigures t={r} currency={currency} />
                  </td>
                  <td className="num hidden px-3 py-2 whitespace-nowrap text-muted-foreground @2xl:table-cell">
                    {formatDateLong(r.item.boughtOn)} → {formatDateLong(r.soldOn)}
                  </td>
                  <td className="hidden px-3 py-2 text-right @xl:table-cell">
                    <Proceeds t={r} currency={currency} />
                  </td>
                  <td className="hidden px-3 py-2 text-right @xl:table-cell">
                    <Basis t={r} currency={currency} />
                  </td>
                  <td className="px-4 py-2 text-right">
                    <Money cents={r.gain} currency={currency} tone="flow" signDisplay="exceptZero" />
                  </td>
                </tr>
              ))}
              <TotalRow label={`Total, ${g.label.toLowerCase()}`} t={g.totals} currency={currency} />
            </tbody>
          ))}
          {groups.length > 1 && (
            <tbody>
              <TotalRow label={`Total, ${sold.year}`} t={sold.all} currency={currency} />
            </tbody>
          )}
        </table>
      </div>
      <p className="border-t border-hairline px-4 py-2 text-xs text-muted-foreground">
        Proceeds = what it sold for − selling costs (fees, postage). Cost = what you paid + its other costs (grading, shipping, sales
        tax), shown beneath when there were any. Collectibles sold after more than a year are kept apart because their long-term gains
        have a rate of their own.
      </p>
    </section>
  );
}
