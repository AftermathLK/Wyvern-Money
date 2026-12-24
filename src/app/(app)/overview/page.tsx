import type { Metadata } from "next";
import Link from "next/link";
import { SafeToSpendMeter } from "@/components/budget/safe-to-spend-meter";
import { OtherCurrencyNote } from "@/components/common/other-currency-note";
import { PageHeader } from "@/components/common/page-header";
import { CashFlowCard } from "@/components/overview/cash-flow-card";
import { LowBalanceNote } from "@/components/overview/low-balance-note";
import { FirstAccountCard } from "@/components/overview/first-account-card";
import { NeedsReviewCard } from "@/components/overview/needs-review-card";
import { NetWorthCard } from "@/components/overview/net-worth-card";
import { OverviewCustomize } from "@/components/overview/overview-customize";
import { SpendingDonutCard } from "@/components/overview/spending-donut-card";
import { StaleDataNote } from "@/components/overview/stale-data-note";
import { UpcomingBillsCard } from "@/components/overview/upcoming-bills-card";
import { WatchlistsCard } from "@/components/overview/watchlists-card";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getHousehold, getScope, getSelectedMonth, requireSession } from "@/lib/auth/dal";
import { getStaleSummary } from "@/lib/data/coverage";
import { getLowBalanceAhead } from "@/lib/data/forecast";
import { getOverviewData, getOverviewLayout } from "@/lib/data/overview";
import { getUpcomingBills } from "@/lib/data/recurring";
import { getWatchlists } from "@/lib/data/saved-reports";
import { formatMonthLabel, todayISO } from "@/lib/dates";
import { monthPaceBps } from "@/lib/finance/budget";
import type { OverviewCardId } from "@/lib/finance/overview-layout";
import { loadPrefs } from "@/lib/notify/engine";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Overview" };

const BILL_DAYS = 14;

export default async function OverviewPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const [scope, month] = await Promise.all([getScope(), getSelectedMonth(household.timezone)]);
  const today = todayISO(household.timezone);
  const prefs = (await loadPrefs([auth.user.id])).get(auth.user.id)!;
  const [data, bills, stale, lowAhead, layout, watchlists] = await Promise.all([
    getOverviewData(auth, scope, month, today),
    getUpcomingBills(auth, scope, today, BILL_DAYS),
    getStaleSummary(auth, scope, today),
    prefs.notifyLowBalance ? getLowBalanceAhead(auth, scope, today, prefs.lowBalanceThresholdCents, prefs.lowBalanceDays) : [],
    getOverviewLayout(auth),
    getWatchlists(auth, month, today),
  ]);
  const currency = household.baseCurrency;
  const isCurrent = month === today.slice(0, 7);

  const cards: Record<OverviewCardId, React.ReactNode> = {
    netWorth: (
      <NetWorthCard
        current={data.netWorth.current}
        assets={data.netWorth.assets}
        liabilities={data.netWorth.liabilities}
        deltas={data.netWorth.deltas}
        series={data.netWorth.series}
        today={today}
        currency={currency}
        scopeLabel={SCOPE_LABELS[scope]}
      />
    ),
    safeToSpend: (
      <Card className="gap-4">
        <CardHeader>
          <CardTitle>Safe to spend</CardTitle>
          <CardDescription>{formatMonthLabel(month)} · income − bills − savings − spent</CardDescription>
          <CardAction>
            <Button asChild size="sm" variant="ghost">
              <Link href="/budget">Budget →</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {data.hasBudget || data.safeToSpend.incomeCents > 0 ? (
            <SafeToSpendMeter data={data.safeToSpend} paceBps={isCurrent ? monthPaceBps(month, today) : null} currency={currency} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Set monthly targets on the <Link href="/budget" className="underline underline-offset-4">Budget</Link> page to
              see what&apos;s safe to spend.
            </p>
          )}
        </CardContent>
      </Card>
    ),
    cashFlow: <CashFlowCard months={data.cashFlow} selected={month} currency={currency} />,
    spending: <SpendingDonutCard total={data.spending.total} givenBack={data.spending.givenBack} slices={data.spending.slices} month={month} currency={currency} />,
    review: (
      <NeedsReviewCard
        count={data.review.count}
        items={data.review.items}
        categoryOptions={data.categoryOptions}
        categoryLabels={data.categoryLabels}
        currency={currency}
      />
    ),
    bills: <UpcomingBillsCard entries={bills.entries} total={bills.totalOutflow} today={today} currency={currency} days={BILL_DAYS} />,
    // Only for someone with a saved report that has a target.
    watchlists: watchlists.length ? <WatchlistsCard lists={watchlists} currency={currency} /> : null,
  };
  const shown = layout.order.filter((id) => !layout.hidden.includes(id) && cards[id] != null);

  return (
    <>
      <PageHeader
        title="Overview"
        description={`${SCOPE_LABELS[scope]} · ${formatMonthLabel(month)} · ${data.accountCount} account${data.accountCount === 1 ? "" : "s"}`}
        actions={<OverviewCustomize layout={layout} />}
      />
      <StaleDataNote summary={stale} />
      <OtherCurrencyNote />
      <LowBalanceNote ahead={lowAhead} thresholdCents={prefs.lowBalanceThresholdCents} />

      {data.accountCount === 0 && <FirstAccountCard anywhere={scope === "all"} />}

      {shown.length ? (
        <div className="grid gap-4 xl:grid-cols-3">
          {shown.map((id) => (
            <div key={id} className={cn("min-w-0 *:h-full", layout.wide.includes(id) && "xl:col-span-2")}>
              {cards[id]}
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-hairline px-4 py-10 text-center text-sm text-muted-foreground">
          Every card is hidden. Use Customize to bring some back.
        </p>
      )}
    </>
  );
}
