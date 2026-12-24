"use client";

import {
  CalendarClock,
  CalendarSync,
  Check,
  ChevronRight,
  CircleOff,
  Copy,
  EyeOff,
  ListFilter,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  dismissSuggestionAction,
  keepSubscriptionAction,
  setRecurringActiveAction,
  setSubscriptionAction,
  trackSubscriptionAction,
  updateSubscriptionPriceAction,
} from "@/lib/actions/recurring";
import type { ActionResult } from "@/lib/actions/result";
import { callAction } from "@/lib/call-action";
import type { SubscriptionAuditData, SubscriptionRow } from "@/lib/data/subscriptions";
import { addDays, dayLabel, diffDays, formatMonthLabel } from "@/lib/dates";
import { FREQUENCY_LABEL } from "@/lib/finance/recurring";
import { NEW_DAYS, QUIET_DAYS, type AuditFlag } from "@/lib/finance/subscriptions";
import { formatBps, formatCents, percentBps } from "@/lib/money";
import { readAgain } from "@/lib/read-again";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { RecurringNav } from "./recurring-nav";

type Result = ActionResult<unknown>;

/** A day, with its year when it is most of a year away. */
const when = (date: string, today: string) => dayLabel(date, Math.abs(diffDays(date, today)) > 300);

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

const PER_PERIOD: Record<SubscriptionRow["frequency"], string> = {
  weekly: "a week",
  biweekly: "every 2 weeks",
  semimonthly: "twice a month",
  monthly: "a month",
  quarterly: "a quarter",
  semiannual: "every 6 months",
  annual: "a year",
};

function chargesHref(s: SubscriptionRow): string {
  const q = new URLSearchParams();
  if (s.accountId) q.set("account", s.accountId);
  q.set("q", s.payee);
  return `/transactions?${q.toString()}`;
}

/** One line per sign, in plain words. */
function FlagLine({ f, s, currency, today }: { f: AuditFlag; s: SubscriptionRow; currency: string; today: string }) {
  const money = (c: number) => formatCents(c, { currency });
  let icon = <TriangleAlert className="size-3.5 text-warning" aria-hidden />;
  let text: React.ReactNode;
  switch (f.kind) {
    case "price_up": {
      const c = s.change!;
      icon = <TrendingUp className="size-3.5 text-warning" aria-hidden />;
      text = (
        <>
          Up from <span className="num">{money(c.fromCents)}</span> to <span className="num">{money(c.toCents)}</span> on {when(c.date, today)}:{" "}
          <span className="num">{money(c.yearlyDeltaCents)}</span> more a year
        </>
      );
      break;
    }
    case "only_charge":
      icon = <EyeOff className="size-3.5 text-muted-foreground" aria-hidden />;
      text = `Nothing else charged to ${s.accountName ?? "its account"} in ${QUIET_DAYS} days`;
      break;
    case "duplicate": {
      icon = <Copy className="size-3.5 text-muted-foreground" aria-hidden />;
      const o = s.duplicateOf;
      text = !o
        ? "Paid twice?"
        : o.accountName && o.accountName !== s.accountName
          ? `Also paid as ${o.name} from ${o.accountName}`
          : `Charged twice on ${s.accountName ?? "this account"}, also as ${o.name}`;
      break;
    }
    case "new":
      icon = <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />;
      text = `New: first charged ${when(s.firstCharge!, today)}. A free trial that turned into a charge?`;
      break;
    case "renews_soon":
      icon = <CalendarClock className="size-3.5 text-muted-foreground" aria-hidden />;
      text =
        s.nextCharge! < today ? (
          <>
            Its renewal for <span className="num">{money(s.priceCents)}</span> was due {when(s.nextCharge!, today)} and hasn&apos;t been charged yet
          </>
        ) : (
          <>
            Renews {when(s.nextCharge!, today)} for <span className="num">{money(s.priceCents)}</span>: cancel before then if you no longer use it
          </>
        );
      break;
    case "charged_after_pause":
      text = `Charged ${when(s.lastCharge!, today)}, after it was paused here: still running?`;
      break;
  }
  return (
    <li className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <span className="mt-px shrink-0">{icon}</span>
      <span>{text}</span>
    </li>
  );
}

function RowMenu({
  s,
  currency,
  busy,
  run,
}: {
  s: SubscriptionRow;
  currency: string;
  busy: boolean;
  run: (key: string, fn: () => Promise<Result>, success?: string) => void;
}) {
  const found = { accountId: s.accountId!, merchantKey: s.merchantKey! };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${s.name}`} disabled={busy}>
          {busy ? <Spinner /> : <MoreHorizontal />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {!s.tracked && (
          <DropdownMenuItem onSelect={() => run(s.key, () => trackSubscriptionAction(found), `Tracking ${s.name}`)}>
            <Plus /> Track as a subscription
          </DropdownMenuItem>
        )}
        {s.tracked && s.editable && s.staleTrackedCents !== null && (
          <DropdownMenuItem
            onSelect={() =>
              run(s.key, () => updateSubscriptionPriceAction({ id: s.seriesId! }), `${s.name} now tracked at ${formatCents(s.priceCents, { currency })}`)
            }
          >
            <RefreshCw /> Track at <span className="num">{formatCents(s.priceCents, { currency })}</span>
          </DropdownMenuItem>
        )}
        {s.flags.length > 0 && s.state === "active" && s.editable && (
          <DropdownMenuItem
            onSelect={() => run(s.key, () => keepSubscriptionAction(s.tracked ? { id: s.seriesId! } : found), `Keeping ${s.name}`)}
          >
            <Check /> Keep it
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href={chargesHref(s)}>
            <ListFilter /> Show charges
          </Link>
        </DropdownMenuItem>
        {s.editable && <DropdownMenuSeparator />}
        {s.tracked && s.editable && (
          <DropdownMenuItem
            onSelect={() =>
              run(
                s.key,
                () => setRecurringActiveAction({ id: s.seriesId!, isActive: s.state === "paused" }),
                s.state === "paused" ? `Resumed ${s.name}` : `Paused ${s.name}`,
              )
            }
          >
            {s.state === "paused" ? <Play /> : <Pause />} {s.state === "paused" ? "Resume" : "Pause"}
          </DropdownMenuItem>
        )}
        {s.tracked && s.editable && (
          <DropdownMenuItem onSelect={() => run(s.key, () => setSubscriptionAction({ id: s.seriesId!, isSubscription: false }), `${s.name} is a bill now`)}>
            <CircleOff /> Not a subscription
          </DropdownMenuItem>
        )}
        {!s.tracked && (
          <DropdownMenuItem onSelect={() => run(s.key, () => dismissSuggestionAction({ ...found, direction: "out" }), `${s.name} won't be suggested again`)}>
            <X /> Not recurring
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LevelLine({ l, last, currency }: { l: SubscriptionRow["levels"][number]; last: boolean; currency: string }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <Money cents={l.priceCents} currency={currency} className="font-medium" />
      <span className="text-muted-foreground">
        {last ? `since ${dayLabel(l.from, true)}` : `${dayLabel(l.from, true)} – ${dayLabel(l.to, true)}`} ·{" "}
        <span className="num">{l.count}</span> charge{l.count === 1 ? "" : "s"}
      </span>
    </li>
  );
}

function SubscriptionItem({
  s,
  currency,
  today,
  historyFrom,
  busy,
  run,
}: {
  s: SubscriptionRow;
  currency: string;
  today: string;
  historyFrom: string;
  busy: boolean;
  run: (key: string, fn: () => Promise<Result>, success?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const c = s.change;
  const changePct = c ? percentBps(c.toCents - c.fromCents, c.fromCents) : 0;
  const detailId = `sub-${s.key.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <li>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-4 py-2.5 @2xl:grid-cols-[minmax(0,1.6fr)_7.5rem_6.5rem_6.5rem_minmax(0,1fr)_auto]">
        <button
          type="button"
          className="flex min-w-0 items-start gap-1.5 text-left"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronRight className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium" title={s.name}>
                {s.name}
              </span>
              {c && c.toCents !== c.fromCents && (
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[10px] font-medium",
                    c.toCents > c.fromCents ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground",
                  )}
                  title={`${c.toCents > c.fromCents ? "Up" : "Down"} from ${formatCents(c.fromCents, { currency })} on ${dayLabel(c.date, true)}`}
                >
                  {c.toCents > c.fromCents ? <TrendingUp className="size-3" aria-hidden /> : <TrendingDown className="size-3" aria-hidden />}
                  <span className="num">{formatBps(Math.abs(changePct), { digits: 0 })}</span>
                </span>
              )}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {!s.tracked && (
                <span className="shrink-0 rounded-full border border-dashed border-hairline px-1.5 text-[10px]" title="Found in your history, not tracked yet">
                  Found
                </span>
              )}
              {s.scope === "personal" && <span className="shrink-0 rounded-full border border-hairline px-1.5 text-[10px]">Only you</span>}
              <span className="truncate">
                {FREQUENCY_LABEL[s.frequency]}
                <span className="@2xl:hidden">{s.accountName && ` · ${s.accountName}`}</span>
              </span>
            </span>
          </span>
        </button>
        <div className="hidden text-sm @2xl:block">
          {s.nextCharge ? (
            <div>
              {s.nextCharge < today ? "Due" : "Next"} {when(s.nextCharge, today)}
            </div>
          ) : (
            <div className="text-muted-foreground">—</div>
          )}
          {s.lastCharge && <div className="text-xs text-muted-foreground">Last {when(s.lastCharge, today)}</div>}
        </div>
        <div className="text-right">
          <Money cents={s.priceCents} currency={currency} className="text-sm" />
          <div className="text-[11px] text-muted-foreground">{PER_PERIOD[s.frequency]}</div>
        </div>
        <div className="hidden text-right @2xl:block">
          <Money cents={s.yearlyCents} currency={currency} className="text-sm" />
          <div className="text-[11px] text-muted-foreground">a year</div>
        </div>
        <div className="hidden truncate text-sm text-muted-foreground @2xl:block" title={s.accountName ?? undefined}>
          {s.accountName ?? "Any account"}
        </div>
        <div className="flex justify-end">
          <RowMenu s={s} currency={currency} busy={busy} run={run} />
        </div>
      </div>
      {open && (
        <div id={detailId} className="grid gap-3 border-t border-dashed border-hairline bg-muted/30 px-4 py-3 pl-10 text-sm @2xl:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <div className="text-xs font-medium text-muted-foreground">Price</div>
            {s.levels.length ? (
              <ul className="grid gap-1">
                {s.levels.map((l, i) => (
                  <LevelLine key={l.from} l={l} last={i === s.levels.length - 1} currency={currency} />
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">Its charges vary, so this is its usual amount.</p>
            )}
          </div>
          <div className="grid content-start gap-1 text-xs text-muted-foreground">
            <div>
              <span className="@2xl:hidden">
                <Money cents={s.yearlyCents} currency={currency} className="text-foreground" /> a year at today&apos;s price.{" "}
              </span>
              Charged <Money cents={s.paidYearCents} currency={currency} className="text-foreground" /> in the last 12 months
              {s.firstCharge && (
                <>
                  , <span className="num">{s.chargeCount}</span> charge{s.chargeCount === 1 ? "" : "s"} since{" "}
                  {/* A first charge near the start of the history read may well have come earlier. */}
                  {s.firstCharge <= addDays(historyFrom, 31) ? "before " : ""}
                  {formatMonthLabel(s.firstCharge.slice(0, 7))}
                </>
              )}
              .
            </div>
            {s.lastCharge && (
              <div className="@2xl:hidden">
                Last charged {when(s.lastCharge, today)}
                {s.nextCharge &&
                  (s.nextCharge < today ? <>, due {when(s.nextCharge, today)} and not charged yet</> : <>, next about {when(s.nextCharge, today)}</>)}
                .
              </div>
            )}
            {s.staleTrackedCents !== null && (
              <div>
                Tracked at <span className="num">{formatCents(s.staleTrackedCents, { currency })}</span> on Bills &amp; income, so its bill reminders and the
                forecast use that.{" "}
                {s.editable && (
                  <Button
                    size="sm"
                    variant="link"
                    className="h-auto px-1 py-0 text-xs"
                    disabled={busy}
                    onClick={() => run(s.key, () => updateSubscriptionPriceAction({ id: s.seriesId! }), `${s.name} now tracked at ${formatCents(s.priceCents, { currency })}`)}
                  >
                    Track at {formatCents(s.priceCents, { currency })}
                  </Button>
                )}
              </div>
            )}
            <div>
              <Link href={chargesHref(s)} className="underline underline-offset-2 hover:text-foreground">
                Show its charges
              </Link>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

function LookRow({
  s,
  currency,
  today,
  busy,
  run,
}: {
  s: SubscriptionRow;
  currency: string;
  today: string;
  busy: boolean;
  run: (key: string, fn: () => Promise<Result>, success?: string) => void;
}) {
  const paused = s.state === "paused";
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{s.name}</span>
          {!s.tracked && (
            <span className="shrink-0 rounded-full border border-dashed border-hairline px-1.5 text-[10px] text-muted-foreground" title="Found in your history, not tracked yet">
              Found
            </span>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          <span className="num">{formatCents(s.priceCents, { currency })}</span> {PER_PERIOD[s.frequency]}
          {s.accountName && ` · ${s.accountName}`}
        </div>
        <ul className="mt-1.5 grid gap-1">
          {s.flags.map((f) => (
            <FlagLine key={f.kind} f={f} s={s} currency={currency} today={today} />
          ))}
        </ul>
      </div>
      <div className="flex items-center gap-1">
        {s.editable &&
          (paused ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(s.key, () => setRecurringActiveAction({ id: s.seriesId!, isActive: true }), `Resumed ${s.name}`)}>
              {busy ? <Spinner /> : <Play />} Resume
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              title="You still use it: these signs go quiet for a year (a later price rise still shows)"
              onClick={() =>
                run(s.key, () => keepSubscriptionAction(s.tracked ? { id: s.seriesId! } : { accountId: s.accountId!, merchantKey: s.merchantKey! }), `Keeping ${s.name}`)
              }
            >
              {busy ? <Spinner /> : <Check />} Keep it
            </Button>
          ))}
        <Button size="sm" variant="ghost" asChild>
          <Link href={chargesHref(s)}>Charges</Link>
        </Button>
      </div>
    </li>
  );
}

/** `note`: what no total counts (`OtherCurrencyNote`). */
export function SubscriptionsView({ data, currency, note }: { data: SubscriptionAuditData; currency: string; note?: React.ReactNode }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function run(key: string, fn: () => Promise<Result>, success?: string) {
    setBusy(key);
    startTransition(async () => {
      const res = await callAction(fn);
      if (!res.ok) toast.error(res.error ?? "Something went wrong.");
      else if (success) toast.success(success);
      readAgain(router, res);
      setBusy(null);
    });
  }

  const t = data.totals;
  const running = data.rows.filter((r) => r.state === "active");
  const look = data.rows.filter((r) => r.flags.length > 0);
  const stopped = data.rows.filter((r) => r.state === "stopped");

  return (
    <>
      <PageHeader title="Recurring" description={`${SCOPE_LABELS[data.scope]} · ${t.count} subscription${t.count === 1 ? "" : "s"} · charges since ${dayLabel(data.historyFrom, true)}`} />
      <RecurringNav />
      {note}

      {data.rows.length === 0 ? (
        <Empty className="rounded-xl border border-hairline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarSync />
            </EmptyMedia>
            <EmptyTitle>No subscriptions found</EmptyTitle>
            <EmptyDescription>
              A subscription here is a charge of the same amount that repeats, from a known service or in a category called Subscriptions. To add one,
              track the bill on Bills &amp; income and switch on Subscription when you edit it.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label="A year of subscriptions"
              hint={
                <>
                  <span className="num">{formatCents(t.monthlyCents, { currency })}</span> a month · <span className="num">{t.count}</span> running
                </>
              }
            >
              <Money cents={t.yearlyCents} currency={currency} hideCents />
            </Stat>
            <Stat label="Charged in the last 12 months" hint="Stopped ones included">
              <Money cents={t.paidYearCents} currency={currency} hideCents />
            </Stat>
            <Stat
              label="Price rises"
              hint={
                t.rises ? (
                  <>
                    <span className="num">{formatCents(t.risesYearlyCents, { currency })}</span> more a year
                  </>
                ) : (
                  "None in the last year"
                )
              }
            >
              <span className="num">{t.rises}</span>
            </Stat>
            <Stat label="Worth a look" hint="Forgotten, doubled, new or renewing">
              <span className="num">{t.worthALook}</span>
            </Stat>
          </div>

          <div className="grid gap-4">
            {look.length > 0 && (
              <Card className="gap-0 pb-0">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2">
                    <TriangleAlert className="size-4 text-muted-foreground" aria-hidden /> Worth a look
                  </CardTitle>
                  <CardDescription>
                    Cancel with the provider if you no longer use one: once its charges stop, it leaves this page. Keep it quiets these signs for a year.
                  </CardDescription>
                </CardHeader>
                <ul className="divide-y divide-hairline border-t border-hairline">
                  {look.map((s) => (
                    <LookRow key={s.key} s={s} currency={s.otherCurrency ?? currency} today={data.today} busy={busy === s.key} run={run} />
                  ))}
                </ul>
              </Card>
            )}

            <Card className="@container gap-0 pb-0">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2">
                  <CalendarSync className="size-4 text-muted-foreground" aria-hidden /> Subscriptions
                </CardTitle>
                <CardDescription>Most expensive first, by what a year costs at today&apos;s price. Open one for its price history.</CardDescription>
              </CardHeader>
              <div
                className="hidden grid-cols-[minmax(0,1.6fr)_7.5rem_6.5rem_6.5rem_minmax(0,1fr)_auto] gap-x-4 border-t border-hairline px-4 py-2 text-xs text-muted-foreground @2xl:grid"
                aria-hidden
              >
                <span className="pl-5">Subscription</span>
                <span>Next charge</span>
                <span className="text-right">Price</span>
                <span className="text-right">A year</span>
                <span>Account</span>
                <span className="w-8" />
              </div>
              {running.length === 0 ? (
                <p className="border-t border-hairline px-4 py-6 text-center text-sm text-muted-foreground">None running right now.</p>
              ) : (
                <ul className="divide-y divide-hairline border-t border-hairline">
                  {running.map((s) => (
                    <SubscriptionItem key={s.key} s={s} currency={s.otherCurrency ?? currency} today={data.today} historyFrom={data.historyFrom} busy={busy === s.key} run={run} />
                  ))}
                </ul>
              )}
            </Card>

            {stopped.length > 0 && (
              <Card className="gap-0 pb-0">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2">
                    <CircleOff className="size-4 text-muted-foreground" aria-hidden /> No longer charged
                  </CardTitle>
                  <CardDescription>Tracked as subscriptions, but no charge lately. Cancelled? Pause them so reminders and the forecast leave them out.</CardDescription>
                </CardHeader>
                <ul className="divide-y divide-hairline border-t border-hairline">
                  {stopped.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{s.name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {s.lastCharge ? `Last charged ${dayLabel(s.lastCharge, true)}` : `No charge found since ${dayLabel(data.historyFrom, true)}`}
                          {s.accountName && ` · ${s.accountName}`}
                        </div>
                      </div>
                      <Money cents={s.priceCents} currency={s.otherCurrency ?? currency} className="text-sm text-muted-foreground" />
                      {s.editable && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === s.key}
                          onClick={() => run(s.key, () => setRecurringActiveAction({ id: s.seriesId!, isActive: false }), `Paused ${s.name}`)}
                        >
                          {busy === s.key ? <Spinner /> : <Pause />} Pause
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <Card className="border-dashed shadow-none">
              <CardContent className="grid gap-1.5 text-xs text-muted-foreground">
                <p>
                  <span className="font-medium text-foreground">How this is worked out.</span> A subscription is a tracked bill marked as one, or a charge
                  of the same amount that repeats in your history and comes from a known service or sits in a category called Subscriptions (shown as
                  Found until you track it). Its price is its latest charge; a year is that price times the charges in a year.
                </p>
                <p>
                  A price change counts once the new price is charged; a one-off charge between two equal ones (a prorated month, an add-on) is set
                  aside. Worth a look: a rise in the last year, nothing else charged to its account in {QUIET_DAYS} days, the same service paid twice, a
                  first charge in the last {NEW_DAYS} days, a yearly or quarterly charge within 30 days, or a charge after it was paused here.
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
