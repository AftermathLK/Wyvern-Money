import { CalendarClock, Users } from "lucide-react";
import type { Metadata } from "next";
import { AccountsNav } from "@/components/accounts/accounts-nav";
import { CardDetailsButton } from "@/components/accounts/card-details-dialog";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getCardsPageData, type CardView } from "@/lib/data/cards";
import { dayLabel, diffDays, todayISO, type ISODate } from "@/lib/dates";
import { BUFFER_DAYS } from "@/lib/finance/cards";
import { formatBps } from "@/lib/money";
import { SCOPE_LABELS } from "@/lib/scope";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Cards" };

const ordinal = (d: number) => (d === 31 ? "last day of the month" : `${d}${d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th"}`);

/** A thin bar of how much of the limit is used (one hue: it's a magnitude, not a verdict). */
function UseBar({ bps, className }: { bps: number | null; className?: string }) {
  if (bps === null) return null;
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} aria-hidden>
      <div className="h-full rounded-full bg-networth" style={{ width: `${Math.min(100, Math.max(0, bps / 100))}%` }} />
    </div>
  );
}

function closingText(c: CardView, today: ISODate): { main: string; sub: string } | null {
  if (!c.closing) return null;
  const days = diffDays(c.closing.next, today);
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  return {
    main: `${dayLabel(c.closing.next)} · ${when}`,
    sub:
      c.closing.basis === "statements"
        ? `the ${ordinal(c.closing.day)}, from ${c.closing.statements} statement${c.closing.statements === 1 ? "" : "s"}`
        : `the ${ordinal(c.closing.day)}, as typed`,
  };
}

export default async function CardsPage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const today = todayISO(household.timezone);
  const data = await getCardsPageData(auth, scope, today, household.baseCurrency);
  const { cards, totals, cash } = data;
  const currency = household.baseCurrency;

  return (
    <>
      <PageHeader title="Accounts & connections" description={`${SCOPE_LABELS[scope]} · ${cards.length} card${cards.length === 1 ? "" : "s"}`} className="mb-4" />
      <AccountsNav />

      {cards.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No credit cards here</EmptyTitle>
            <EmptyDescription>Link or add a credit card account; how much of its limit is used, and when its statement closes, shows up here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="gap-3">
              <CardHeader>
                <CardTitle>Are your cards covered?</CardTitle>
                <CardDescription>
                  Checking, savings and cash ({cash.cashAccounts} account{cash.cashAccounts === 1 ? "" : "s"}) against what the cards owe.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <dl className="grid grid-cols-3 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">Cash</dt>
                    <dd className="font-semibold">
                      <Money cents={cash.cashCents} currency={currency} hideCents />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Cards owe</dt>
                    <dd className="font-semibold">
                      <Money cents={cash.owedCents} currency={currency} hideCents />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{cash.leftCents >= 0 ? "Left after paying them" : "Short by"}</dt>
                    <dd className={cn("font-semibold", cash.leftCents < 0 && "text-outflow")}>
                      <Money cents={Math.abs(cash.leftCents)} currency={currency} hideCents />
                    </dd>
                  </div>
                </dl>
                <p className="text-sm">
                  {cash.days === null ? (
                    <span className="text-muted-foreground">No spending yet to measure a cash buffer by.</span>
                  ) : cash.leftCents <= 0 ? (
                    <>The cards owe more than the cash, so there&apos;s no buffer left over.</>
                  ) : (
                    <>
                      That&apos;s <strong className="num">{cash.days}</strong> day{cash.days === 1 ? "" : "s"} of your usual spending (
                      <Money cents={cash.dailyCents ?? 0} currency={currency} /> a day over the last {cash.spanDays === BUFFER_DAYS ? BUFFER_DAYS : cash.spanDays} days).
                    </>
                  )}
                </p>
              </CardContent>
            </Card>

            <Card className="gap-3">
              <CardHeader>
                <CardTitle>Card use</CardTitle>
                <CardDescription>What the cards owe out of their limits, the same for everyone who sees them.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                {totals.useBps === null ? (
                  <p className="text-sm text-muted-foreground">No limits known yet: add one with a card&apos;s pencil below.</p>
                ) : (
                  <>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-2xl font-semibold num">{formatBps(totals.useBps, { digits: 0 })}</span>
                      <span className="text-sm text-muted-foreground">
                        <Money cents={totals.owedWithLimitCents} currency={currency} hideCents /> of <Money cents={totals.limitCents} currency={currency} hideCents />
                      </span>
                    </div>
                    <UseBar bps={totals.useBps} className="h-2" />
                  </>
                )}
                {totals.withoutLimit > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {totals.withoutLimit} card{totals.withoutLimit === 1 ? " has" : "s have"} no limit known and {totals.withoutLimit === 1 ? "isn't" : "aren't"} in
                    the percentage.
                  </p>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
            <Table className="table-fixed">
              <colgroup>
                <col />
                <col className="w-28" />
                <col className="hidden w-28 @xl:table-column" />
                <col className="hidden w-36 @2xl:table-column" />
                <col className="hidden w-48 @5xl:table-column" />
                <col className="w-10" />
              </colgroup>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4 text-xs">Card</TableHead>
                  <TableHead className="text-right text-xs">Owes</TableHead>
                  <TableHead className="hidden text-right text-xs @xl:table-cell">Limit</TableHead>
                  <TableHead className="hidden text-xs @2xl:table-cell">Use</TableHead>
                  <TableHead className="hidden text-xs @5xl:table-cell">Statement closes</TableHead>
                  <TableHead className="pr-2">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cards.map((c) => {
                  const closing = closingText(c, today);
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="pl-4">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {c.visibility === "shared" && <Users className="size-3.5 shrink-0 text-muted-foreground" aria-label="Shared:" />}
                          <span className="truncate font-medium" title={c.name}>
                            {c.name}
                          </span>
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {[c.institution, c.mask && `··${c.mask}`].filter(Boolean).join(" ")}
                          <span className="@2xl:hidden">{c.useBps !== null ? ` · ${formatBps(c.useBps, { digits: 0 })} used` : ""}</span>
                        </div>
                        {closing && (
                          <div className="flex items-center gap-1 truncate text-xs text-muted-foreground @5xl:hidden">
                            <CalendarClock className="size-3 shrink-0" aria-hidden /> closes {closing.main}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Money cents={c.owedCents} currency={c.currency} />
                        {c.balanceCents > 0 && <div className="text-xs text-muted-foreground">credit balance</div>}
                      </TableCell>
                      <TableCell className="hidden text-right @xl:table-cell">
                        {c.limitCents ? <Money cents={c.limitCents} currency={c.currency} hideCents /> : <span className="text-muted-foreground">—</span>}
                        {c.limitSource === "typed" && <div className="text-xs text-muted-foreground">typed</div>}
                      </TableCell>
                      <TableCell className="hidden @2xl:table-cell">
                        {c.useBps === null ? (
                          <span className="text-xs text-muted-foreground">no limit known</span>
                        ) : (
                          <div className="grid gap-1">
                            <span className="num text-sm">{formatBps(c.useBps, { digits: 0 })}</span>
                            <UseBar bps={c.useBps} />
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="hidden @5xl:table-cell">
                        {closing ? (
                          <>
                            <div className="num text-sm">{closing.main}</div>
                            <div className="truncate text-xs text-muted-foreground">{closing.sub}</div>
                          </>
                        ) : (
                          <span className="text-xs text-muted-foreground">not known</span>
                        )}
                      </TableCell>
                      <TableCell className="pr-2 text-right">
                        {c.editable && (
                          <CardDetailsButton
                            card={{
                              id: c.id,
                              name: c.name,
                              currency: c.currency,
                              limitSource: c.limitSource,
                              limitCents: c.limitCents,
                              closingBasis: c.closing?.basis ?? null,
                              typed: c.typed,
                            }}
                          />
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            A card&apos;s limit comes from its bank when the feed sends one (Plaid does, SimpleFIN doesn&apos;t), else from what you type. The closing
            day comes from PDF statements imported here, else from what you type; the balance on that day is the one the statement shows, and
            usually the one reported to credit bureaus. The cash buffer is your cash once every card is paid, in days of what you spent over
            the last {BUFFER_DAYS} days (card purchases included, transfers left out).
            {data.leftOut > 0 && ` ${data.leftOut} account${data.leftOut === 1 ? " in another currency is" : "s in other currencies are"} left out of the totals.`}
          </p>
        </div>
      )}
    </>
  );
}
