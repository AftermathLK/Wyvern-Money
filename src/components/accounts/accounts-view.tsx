"use client";

import { Archive, ChevronDown, EyeOff, Plus } from "lucide-react";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import type { AccountsPageData } from "@/lib/data/accounts";
import type { ProviderId } from "@/lib/db/schema/enums";
import { countsInNetWorth } from "@/lib/finance/cash-flow";
import { sumCents } from "@/lib/money";
import { CONNECTABLE_PROVIDERS, PROVIDER_META } from "@/lib/providers/meta";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { AccountSuggestions } from "./account-suggestions";
import { AccountsNav } from "./accounts-nav";
import { AccountsList } from "./accounts-list";
import { ConnectionsPanel } from "./connections-panel";
import { PROVIDER_ICONS } from "./labels";
import { ManualAccountDialog } from "./manual-account-dialog";
import { usePlaidConnect } from "./plaid-connect";
import { ProvidersGrid } from "./providers-grid";
import type { MemberLite } from "./sharing-dialog";
import { SimplefinDialog } from "./simplefin-dialog";
import { SnaptradeDialog } from "./snaptrade-dialog";

function Stat({ label, cents, tone, currency }: { label: string; cents: number; tone: "networth" | "balance" | "plain"; currency: string }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <Money cents={cents} tone={tone} currency={currency} className="mt-0.5 block text-lg font-semibold tracking-tight sm:text-xl" />
    </div>
  );
}

export function AccountsView({
  data,
  members,
  me,
  isAdmin,
  scope,
  currency,
  note,
}: {
  data: AccountsPageData;
  members: MemberLite[];
  me: string;
  isAdmin: boolean;
  scope: Scope;
  currency: string;
  /** What no total counts (`OtherCurrencyNote`). */
  note?: React.ReactNode;
}) {
  const [dialog, setDialog] = useState<"simplefin" | "snaptrade" | "manual" | null>(null);
  const plaid = usePlaidConnect();

  const active = data.accounts.filter((a) => !a.isArchived);
  const archived = data.accounts.filter((a) => a.isArchived);
  const shown = active.filter((a) => !a.isHidden);
  const hidden = active.filter((a) => a.isHidden);
  const counted = active.filter(countsInNetWorth);
  const assets = sumCents(counted.filter((a) => a.currentBalanceCents > 0).map((a) => a.currentBalanceCents));
  const liabilities = sumCents(counted.filter((a) => a.currentBalanceCents < 0).map((a) => a.currentBalanceCents));

  function connect(provider: ProviderId) {
    if (provider === "plaid") void plaid.start();
    else if (provider === "simplefin" || provider === "snaptrade" || provider === "manual") setDialog(provider);
  }

  return (
    <>
      <PageHeader
        title="Accounts & connections"
        description={`${SCOPE_LABELS[scope]} · ${active.length} account${active.length === 1 ? "" : "s"}`}
        className="mb-4"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm">
                <Plus /> Add account
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {CONNECTABLE_PROVIDERS.map((id) => {
                const Icon = PROVIDER_ICONS[id];
                const status = data.providers[id];
                const ready = status.configured;
                return (
                  <DropdownMenuItem key={id} disabled={!ready} onSelect={() => connect(id)}>
                    <Icon /> {id === "manual" ? "Manual account" : PROVIDER_META[id].name}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <AccountsNav />
      {note}

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Net worth (in scope)" cents={assets + liabilities} tone="networth" currency={currency} />
        <Stat label="Assets" cents={assets} tone="plain" currency={currency} />
        <Stat label="Liabilities" cents={liabilities} tone="balance" currency={currency} />
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0">
          <AccountSuggestions accounts={active} duplicateGroups={data.duplicateGroups} emptyAccountIds={data.emptyAccountIds} />
          {shown.length ? (
            <AccountsList accounts={shown} members={members} all={active} currency={currency} />
          ) : hidden.length ? (
            <p className="rounded-xl border border-dashed border-hairline px-4 py-6 text-center text-sm text-muted-foreground">
              Every account in this scope is hidden.
            </p>
          ) : (
            <Empty className="border border-dashed border-hairline">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Plus />
                </EmptyMedia>
                <EmptyTitle>No accounts in this scope</EmptyTitle>
                <EmptyDescription>
                  {scope === "family"
                    ? "Nothing has been shared with the household yet. Owners can share an account from its Sharing menu."
                    : "Connect a bank, brokerage or add a manual account to get started."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}

          {hidden.length > 0 && (
            <Collapsible className="mt-4">
              <CollapsibleTrigger className="group flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
                <EyeOff className="size-4" /> Hidden ({hidden.length}) · still counted in net worth
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-3">
                <AccountsList accounts={hidden} members={members} all={active} currency={currency} />
              </CollapsibleContent>
            </Collapsible>
          )}

          {archived.length > 0 && (
            <Collapsible className="mt-4">
              <CollapsibleTrigger className="group flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
                <Archive className="size-4" /> Archived ({archived.length})
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-3">
                <AccountsList accounts={archived} members={members} currency={currency} />
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>

        <aside className="grid grid-cols-1 content-start gap-8">
          <section>
            <h2 className="mb-3 text-sm font-medium">Connections</h2>
            <ConnectionsPanel connections={data.connections} />
          </section>
        </aside>
      </div>

      <section className="mt-10">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-medium">Providers</h2>
          <span className="text-xs text-muted-foreground">
            Household currency <span className="num">{currency}</span>
            {data.providers.plaid.environment === "production" && (
              <>
                {" "}
                · <span className="num">{data.plaidProductionItems}</span> live Plaid Item{data.plaidProductionItems === 1 ? "" : "s"} you can see (Trial
                plans allow 10)
              </>
            )}
          </span>
        </div>
        <ProvidersGrid
          providers={data.providers}
          members={members}
          me={me}
          isAdmin={isAdmin}
          onConnect={connect}
          busy={{ plaid: plaid.busy }}
        />
      </section>

      {plaid.dialog}
      <SimplefinDialog open={dialog === "simplefin"} onOpenChange={(o) => !o && setDialog(null)} />
      <SnaptradeDialog open={dialog === "snaptrade"} onOpenChange={(o) => !o && setDialog(null)} />
      <ManualAccountDialog currency={currency} open={dialog === "manual"} onOpenChange={(o) => !o && setDialog(null)} />
    </>
  );
}
