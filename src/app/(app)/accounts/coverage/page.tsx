import { CircleCheckBig, CircleDashed, FileUp, Scale, TrendingDown, Unplug, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccountsNav } from "@/components/accounts/accounts-nav";
import { describeConnection, describeFreshness, describeIssue, monthSpanLabel } from "@/components/accounts/coverage-text";
import { CoverageGrid, type CoverageGroup } from "@/components/accounts/coverage-grid";
import { ACCOUNT_GROUPS } from "@/components/accounts/labels";
import { ShowTransactionsButton } from "@/components/accounts/show-transactions-button";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { getHousehold, getScope, requireSession } from "@/lib/auth/dal";
import { getCoveragePageData, type CoverageAccountView } from "@/lib/data/coverage";
import { formatRelativeTime, todayISO, type ISOMonth } from "@/lib/dates";
import { issueStart } from "@/lib/finance/coverage";
import { SCOPE_LABELS } from "@/lib/scope";

export const metadata: Metadata = { title: "Data coverage" };

/** Problems listed per account before "and N more". */
const PER_ACCOUNT = 4;

const ISSUE_ICONS: Record<string, LucideIcon> = { break: Scale, gap: CircleDashed, negative: TrendingDown, feed: Unplug, imported: FileUp };

interface Item {
  key: string;
  icon: LucideIcon;
  title: string;
  detail: string;
  action: React.ReactNode;
}

function itemsFor(a: CoverageAccountView, freshness: ReturnType<typeof describeFreshness>): Item[] {
  const items: Item[] = [];
  if (freshness.stale && freshness.title) {
    items.push({
      key: "fresh",
      icon: ISSUE_ICONS[a.freshness.kind],
      title: freshness.title,
      detail: freshness.detail ?? "",
      action: freshness.href && (
        <Button asChild size="sm" variant="outline">
          <Link href={freshness.href}>{freshness.action}</Link>
        </Button>
      ),
    });
  }
  // Newest first: the most recent problems are the easiest to fix.
  for (const issue of [...a.issues].sort((x, y) => issueStart(y).localeCompare(issueStart(x)))) {
    const t = describeIssue(issue, a.currency);
    items.push({
      key: `${t.kind}:${issueStart(issue)}`,
      icon: ISSUE_ICONS[t.kind],
      title: t.title,
      detail: t.detail,
      action: (
        <>
          <ShowTransactionsButton accountId={a.id} month={t.month} />
          {t.kind !== "negative" && a.accessLevel !== "viewer" && (
            <Button asChild size="sm" variant="ghost">
              <Link href="/import">Import</Link>
            </Button>
          )}
        </>
      ),
    });
  }
  return items;
}

export default async function CoveragePage() {
  const auth = await requireSession();
  const household = await getHousehold(auth.user.householdId);
  const scope = await getScope();
  const today = todayISO(household.timezone);
  const data = await getCoveragePageData(auth, scope, today);

  const relative = (iso: string) => formatRelativeTime(iso);
  // A broken connection is one item, however many accounts it feeds.
  const connections = data.connections.flatMap((c) => {
    const t = describeConnection(c, relative);
    return t ? [{ ...t, id: c.id }] : [];
  });
  // Plain data for the grid; the issue list (icons and elements) stays on the server.
  const items = new Map<string, Item[]>();
  const enriched = data.accounts.map((a) => {
    const f = describeFreshness(a.freshness, a.accountClass, relative);
    items.set(a.id, itemsFor(a, f));
    return { ...a, freshnessText: f.text, stale: f.stale };
  });
  const groups: CoverageGroup[] = ACCOUNT_GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    accounts: enriched.filter((a) => g.classes.includes(a.accountClass)),
  })).filter((g) => g.accounts.length > 0);
  const withItems = groups.flatMap((g) => g.accounts).map((a) => ({ ...a, items: items.get(a.id) ?? [] })).filter((a) => a.items.length > 0);
  const totalItems = connections.length + withItems.reduce((n, a) => n + a.items.length, 0);
  const where = [
    connections.length > 0 && `${connections.length} connection${connections.length === 1 ? "" : "s"}`,
    withItems.length > 0 && `${withItems.length} account${withItems.length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  const passed = data.accounts.reduce((n, a) => n + a.checks.passed, 0);
  const failed = data.accounts.reduce((n, a) => n + a.checks.failed, 0);
  const fresh = data.accounts.length - enriched.filter((a) => a.stale).length;
  const first: ISOMonth = data.months[0];

  return (
    <>
      <PageHeader
        title="Accounts & connections"
        description={`${SCOPE_LABELS[scope]} · ${data.accounts.length} account${data.accounts.length === 1 ? "" : "s"}`}
        className="mb-4"
      />
      <AccountsNav />

      {data.accounts.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No accounts here</EmptyTitle>
            <EmptyDescription>Add or share an account first; its history shows up here month by month.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid min-w-0 gap-4">
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <Stat label="Up to date" value={`${fresh} of ${data.accounts.length}`} note="accounts synced recently or imported within a month" />
            <Stat
              label="Statement checks"
              value={passed + failed ? `${passed} of ${passed + failed}` : "None yet"}
              note={passed + failed ? "periods where the transactions add up to the balance change" : "import PDF statements or balance files to check against"}
            />
            <Stat label="Needs a look" value={String(totalItems)} note={totalItems ? `across ${where.join(" and ")}` : "nothing looks missing"} />
          </div>

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Needs a look</CardTitle>
              <CardDescription>Gaps, balance checks that fail and connections that stopped syncing, newest first.</CardDescription>
            </CardHeader>
            <CardContent>
              {totalItems === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CircleCheckBig className="size-4 text-inflow" aria-hidden /> Nothing looks missing: every account is current and its balances add up.
                </p>
              ) : (
                <div className="divide-y divide-hairline">
                  {connections.length > 0 && (
                    <section aria-label="Connections" className="py-3 first:pt-0 last:pb-0">
                      <h3 className="text-sm font-medium">Connections</h3>
                      <ul className="mt-2 space-y-3">
                        {connections.map((c) => (
                          <li key={c.id} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="flex min-w-0 gap-2.5">
                              <Unplug className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                              <div className="min-w-0">
                                <p className="text-sm">{c.title}</p>
                                <p className="text-sm text-muted-foreground">{c.detail}</p>
                              </div>
                            </div>
                            <div className="flex shrink-0 gap-1.5 pl-6.5 sm:pl-0">
                              <Button asChild size="sm" variant="outline">
                                <Link href="/accounts">Accounts</Link>
                              </Button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {withItems.map((a) => (
                    <section key={a.id} aria-label={a.name} className="py-3 first:pt-0 last:pb-0">
                      <h3 className="text-sm font-medium">
                        {a.name}
                        {a.mask && <span className="font-normal text-muted-foreground"> ··{a.mask}</span>}
                      </h3>
                      <ul className="mt-2 space-y-3">
                        {a.items.slice(0, PER_ACCOUNT).map((it) => (
                          <li key={it.key} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="flex min-w-0 gap-2.5">
                              <it.icon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                              <div className="min-w-0">
                                <p className="text-sm">{it.title}</p>
                                <p className="text-sm text-muted-foreground">{it.detail}</p>
                              </div>
                            </div>
                            <div className="flex shrink-0 gap-1.5 pl-6.5 sm:pl-0">{it.action}</div>
                          </li>
                        ))}
                      </ul>
                      {a.items.length > PER_ACCOUNT && (
                        <p className="mt-2 pl-6.5 text-sm text-muted-foreground">
                          and {a.items.length - PER_ACCOUNT} older {a.items.length - PER_ACCOUNT === 1 ? "one" : "ones"}: the grid marks every month involved.
                        </p>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Month by month</CardTitle>
              <CardDescription>
                {monthSpanLabel(first, today.slice(0, 7))}. Each square is a month, coloured by where most of its transactions came from.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CoverageGrid months={data.months} groups={groups} currentMonth={today.slice(0, 7)} />
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card className="gap-1 py-3 sm:py-4">
      <CardContent className="px-3 sm:px-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="num mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{value}</p>
        <p className="mt-0.5 hidden text-xs text-muted-foreground sm:block">{note}</p>
      </CardContent>
    </Card>
  );
}
