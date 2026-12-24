"use client";

import { Plus, RefreshCw, TrendingUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { deleteHoldingAction, deleteLotAction, refreshQuotesAction } from "@/lib/actions/investments";
import type { ActionResult } from "@/lib/actions/result";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { InvestmentsPageData } from "@/lib/data/investments";
import type { PerformanceView } from "@/lib/data/performance";
import type { TargetMixView } from "@/lib/data/target-mix";
import { dayLabel } from "@/lib/dates";
import { formatRelativeTime } from "@/lib/dates";
import { formatQuantity } from "@/lib/finance/investments";
import { formatBps, formatCents } from "@/lib/money";
import { readAgain } from "@/lib/read-again";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { AssetClassCard, InvestmentAccountsCard, SectorCard } from "./allocation-cards";
import { HoldingsTable, type HoldingActions } from "./holdings-table";
import { LotDialog, type LotPreset } from "./lot-dialog";
import { PerformanceCard } from "./performance-card";
import { PriceDialog, type PriceTarget } from "./price-dialog";
import { DividendsCard } from "./dividends-card";
import { FundCostsCard } from "./fund-costs-card";
import { InvestmentsNav } from "./investments-nav";
import { TargetMixCard } from "./target-mix-card";

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

function SignedPct({ bps }: { bps: number | null }) {
  if (bps === null) return null;
  return (
    <span className={cn("num", bps > 0 ? "text-inflow" : bps < 0 ? "text-outflow" : "")}>{formatBps(bps, { signDisplay: "exceptZero" })}</span>
  );
}

interface Confirm {
  title: string;
  description: string;
  busyKey: string;
  run: () => Promise<ActionResult<unknown>>;
  success: string;
}

export function InvestmentsView({
  data,
  performance,
  target,
  currency,
  today,
  note,
}: {
  data: InvestmentsPageData;
  performance: PerformanceView;
  target: TargetMixView;
  currency: string;
  today: string;
  /** What no total counts (`OtherCurrencyNote`). */
  note?: React.ReactNode;
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [classFilter, setClassFilter] = useState<string | null>(null);
  const [lotDialog, setLotDialog] = useState<{ open: boolean; preset: LotPreset | null }>({ open: false, preset: null });
  const [priceTarget, setPriceTarget] = useState<PriceTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const manualAccounts = data.accounts.filter((a) => a.isManual && a.editable).map((a) => ({ id: a.id, name: a.name }));
  const t = data.totals;

  function refreshQuotes() {
    startRefresh(async () => {
      const res = await callAction(() => refreshQuotesAction(), NO_ANSWER_READ);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const { updated, failed, notListed, fresh } = res.data;
      const count = `Updated ${updated} quote${updated === 1 ? "" : "s"}.`;
      const noted = notListed.length ? ` Not on Yahoo: ${notListed.join(", ")}.` : "";
      if (failed.length) toast.warning(`${count} No quote for ${failed.join(", ")}.${noted}`);
      else if (updated) toast.success(`${count}${noted}`);
      else toast.success(fresh ? "Quotes are already current." : "Nothing to refresh.");
      router.refresh();
    });
  }

  function runConfirmed(c: Confirm) {
    setConfirm(null);
    setBusy(c.busyKey);
    startTransition(async () => {
      const res = await callAction(c.run);
      if (!res.ok) toast.error(res.error ?? "Something went wrong.");
      else toast.success(c.success);
      readAgain(router, res);
      setBusy(null);
    });
  }

  const actions: HoldingActions = {
    busy,
    onAddLot: (row, p) =>
      setLotDialog({ open: true, preset: { accountId: p.accountId, ticker: row.ticker ?? "", name: row.name, securityType: row.securityType } }),
    onSetPrice: (row, p) => setPriceTarget({ holdingId: p.holdingId, label: row.ticker ?? row.name, price: p.price, priceOverride: p.priceOverride }),
    onRemoveHolding: (row, p) =>
      setConfirm({
        title: `Remove ${row.ticker ?? row.name} from ${p.accountName}?`,
        description: `All ${p.lots.length} tax lot${p.lots.length === 1 ? "" : "s"} are deleted and the account balance drops by ${formatCents(p.valueCents, { currency })}. This can't be undone.`,
        busyKey: p.holdingId,
        run: () => deleteHoldingAction({ holdingId: p.holdingId }),
        success: `Removed ${row.ticker ?? row.name}.`,
      }),
    onDeleteLot: (row, p, lot) =>
      setConfirm({
        title: `Delete this ${row.ticker ?? row.name} lot?`,
        description: `${formatQuantity(lot.quantity)} bought ${dayLabel(lot.date, true)}. ${p.lots.length === 1 ? "It's the only lot, so the holding is removed too." : "The holding is revalued without it."}`,
        busyKey: p.holdingId,
        run: () => deleteLotAction({ holdingId: p.holdingId, lotId: lot.id }),
        success: "Lot deleted.",
      }),
  };

  const description = `${SCOPE_LABELS[data.scope]} · ${data.accounts.length} account${data.accounts.length === 1 ? "" : "s"} · ${data.holdings.length} holding${data.holdings.length === 1 ? "" : "s"}`;
  const header = (
    <PageHeader
      title="Investments"
      description={description}
      actions={
        <>
          {data.quotes.newest && (
            <span className="text-xs text-muted-foreground" suppressHydrationWarning title="Quotes are cached and refreshed on weekday mornings, midday and after the close">
              Quotes {formatRelativeTime(data.quotes.newest)}
            </span>
          )}
          {data.quotes.tickers > 0 && (
            <Button size="sm" variant="outline" onClick={refreshQuotes} disabled={refreshing}>
              <RefreshCw className={cn(refreshing && "animate-spin")} /> Refresh quotes
            </Button>
          )}
          <Button size="sm" onClick={() => setLotDialog({ open: true, preset: null })}>
            <Plus /> Add holding
          </Button>
        </>
      }
    />
  );

  const dialogs = (
    <>
      <LotDialog
        open={lotDialog.open}
        onOpenChange={(open) => setLotDialog((d) => ({ ...d, open }))}
        accounts={manualAccounts}
        preset={lotDialog.preset}
        today={today}
        currency={currency}
      />
      <PriceDialog target={priceTarget} onOpenChange={(o) => !o && setPriceTarget(null)} currency={currency} />
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => confirm && runConfirmed(confirm)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  if (data.accounts.length === 0) {
    return (
      <>
        {header}
        <InvestmentsNav />
        {note}
        <Empty className="rounded-xl border border-hairline bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TrendingUp />
            </EmptyMedia>
            <EmptyTitle>No investment accounts {data.scope === "all" ? "yet" : "in this scope"}</EmptyTitle>
            <EmptyDescription>
              Connect a brokerage (SnapTrade, Plaid, SimpleFIN) or create a manual investment account, then add holdings by ticker and tax lot.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild size="sm">
              <Link href="/accounts">Go to Accounts</Link>
            </Button>
          </EmptyContent>
        </Empty>
        {dialogs}
      </>
    );
  }

  // A balance without holdings is in the Accounts card, not in what follows from holdings.
  const unlisted = data.accounts.filter((a) => !a.holdingCount && a.valueCents).length;
  return (
    <>
      {header}
      <InvestmentsNav />
      {note}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Market value" hint={`${data.holdings.length} holding${data.holdings.length === 1 ? "" : "s"}${unlisted ? `; ${unlisted} account${unlisted === 1 ? " lists" : "s list"} none` : ""}`}>
          <Money cents={t.valueCents} currency={currency} hideCents />
        </Stat>
        <Stat label="Unrealized gain" hint={<SignedPct bps={t.gainBps} />}>
          <Money cents={t.gainCents} currency={currency} hideCents tone="flow" />
        </Stat>
        <Stat label="Day change" hint={<><SignedPct bps={t.dayChangeBps} /> vs. previous close</>}>
          <Money cents={t.dayChangeCents} currency={currency} hideCents tone="flow" />
        </Stat>
        <Stat
          label="Cost basis"
          hint={
            t.noBasisValueCents > 0 ? (
              <>
                <span className="num">{formatCents(t.noBasisValueCents, { currency, hideCents: true })}</span> has no basis
              </>
            ) : (
              "All positions have a basis"
            )
          }
        >
          <Money cents={t.costBasisCents} currency={currency} hideCents />
        </Stat>
      </div>

      <PerformanceCard view={performance} currency={currency} />

      <div className="mb-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <AssetClassCard slices={data.byClass} total={t.valueCents} currency={currency} selected={classFilter} onSelect={setClassFilter} />
        <SectorCard slices={data.bySector} currency={currency} />
        <div className="min-w-0 lg:col-span-2 xl:col-span-1">
          <InvestmentAccountsCard accounts={data.accounts} performance={performance} currency={currency} />
        </div>
      </div>

      <TargetMixCard
        target={target}
        slices={data.byClass}
        currency={currency}
        balanceOnly={data.accounts.filter((a) => a.holdingCount === 0 && a.valueCents !== 0).length}
        selected={classFilter}
        onSelect={setClassFilter}
      />

      <FundCostsCard
        holdings={data.holdings}
        currency={currency}
        balanceOnly={data.accounts.filter((a) => a.holdingCount === 0 && a.valueCents !== 0).length}
      />

      <DividendsCard
        holdings={data.holdings}
        currency={currency}
        today={today}
        balanceOnly={data.accounts.filter((a) => a.holdingCount === 0 && a.valueCents !== 0).length}
      />

      <HoldingsTable
        rows={data.holdings}
        performance={performance}
        currency={currency}
        filter={classFilter}
        onClearFilter={() => setClassFilter(null)}
        actions={actions}
      />

      <p className="mt-3 text-xs text-muted-foreground">
        Connected accounts keep the balance their institution reports; a newer cached quote only changes the value shown here. Manual
        accounts are revalued from quotes.
      </p>

      {dialogs}
    </>
  );
}
