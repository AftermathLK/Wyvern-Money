"use client";

import { Gem, ImageOff, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Money } from "@/components/common/money";
import { PageHeader } from "@/components/common/page-header";
import { InvestmentsNav } from "@/components/investments/investments-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import type { CollectionItemView, CollectionView, ScanOptions } from "@/lib/data/collections";
import { formatDateLong } from "@/lib/dates";
import { KIND_LABELS } from "@/lib/finance/collections";
import { SCOPE_LABELS, type Scope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import { ItemDialog } from "./item-dialog";
import { NewCollectionDialog } from "./new-collection-dialog";

export const photoUrl = (id: string) => `/api/collection-photos/${id}`;

/** "Nothing held", "1 item", "2 items, 5 in all" */
function heldHint(held: number, units: number): string {
  if (!held) return "Nothing held";
  const items = `${held} item${held === 1 ? "" : "s"}`;
  return units > held ? `${items}, ${units} in all` : items;
}

function Stat({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-hairline bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

function Thumb({ item }: { item: CollectionItemView }) {
  const [missing, setMissing] = useState(false);
  const photo = item.photos[0];
  if (!photo || missing) {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden>
        {photo ? <ImageOff className="size-4" /> : <Gem className="size-4" />}
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a private file behind the session, not an optimizable asset
    <img src={photoUrl(photo.id)} alt="" loading="lazy" className="size-10 shrink-0 rounded-md object-cover" onError={() => setMissing(true)} />
  );
}

/** "Base Set · 4/102 · PSA 9" */
export function itemLine(item: Pick<CollectionItemView, "setName" | "number" | "grade" | "kind">): string {
  const parts = [item.setName, item.number ? (item.kind === "card" ? `#${item.number.replace(/^#/, "")}` : item.number) : null, item.grade];
  return parts.filter(Boolean).join(" · ") || KIND_LABELS[item.kind];
}

function ItemName({ item }: { item: CollectionItemView }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Thumb item={item} />
      <div className="min-w-0">
        <div className="truncate font-medium">
          {item.name}
          {item.quantity > 1 && <span className="num ml-1.5 text-xs font-normal text-muted-foreground">× {item.quantity}</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">{itemLine(item)}</div>
      </div>
    </div>
  );
}

function HeldTable({ items, currency, onOpen }: { items: CollectionItemView[]; currency: string; onOpen: (i: CollectionItemView) => void }) {
  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-hairline text-xs text-muted-foreground">
          <tr>
            <th className="w-full px-4 py-2 text-left font-medium">Item</th>
            <th className="hidden px-3 py-2 text-left font-medium @2xl:table-cell">Bought</th>
            <th className="hidden px-3 py-2 text-right font-medium @2xl:table-cell">Cost</th>
            <th className="px-3 py-2 text-right font-medium">Worth</th>
            <th className="hidden px-4 py-2 text-right font-medium @md:table-cell">Gain</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="cursor-pointer border-b border-hairline last:border-0 hover:bg-muted/40" onClick={() => onOpen(item)}>
              <td className="max-w-0 px-4 py-2">
                <button type="button" className="w-full min-w-0 text-left" onClick={(e) => {
                  e.stopPropagation();
                  onOpen(item);
                }}>
                  <ItemName item={item} />
                </button>
              </td>
              <td className="num hidden px-3 py-2 whitespace-nowrap text-muted-foreground @2xl:table-cell">{formatDateLong(item.boughtOn)}</td>
              <td className="hidden px-3 py-2 text-right @2xl:table-cell">
                <Money cents={item.basis} currency={currency} />
              </td>
              <td className="px-3 py-2 text-right">
                <Money cents={item.value} currency={currency} />
                {item.pricing?.follow ? (
                  <div className={cn("text-[11px]", item.market?.stale ? "text-amber-500" : "text-muted-foreground")}>market</div>
                ) : (
                  !item.values.length && <div className="text-[11px] text-muted-foreground">at cost</div>
                )}
              </td>
              <td className="hidden px-4 py-2 text-right @md:table-cell">
                <Money cents={item.gain} currency={currency} tone="flow" signDisplay="exceptZero" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SoldTable({ items, currency, onOpen }: { items: CollectionItemView[]; currency: string; onOpen: (i: CollectionItemView) => void }) {
  return (
    <div className="@container overflow-hidden rounded-xl border border-hairline bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-hairline text-xs text-muted-foreground">
          <tr>
            <th className="w-full px-4 py-2 text-left font-medium">Item</th>
            <th className="hidden px-3 py-2 text-left font-medium @2xl:table-cell">Sold</th>
            <th className="hidden px-3 py-2 text-right font-medium @2xl:table-cell" title="What it sold for − selling costs">
              Proceeds
            </th>
            <th className="px-4 py-2 text-right font-medium">Gain</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="cursor-pointer border-b border-hairline last:border-0 hover:bg-muted/40" onClick={() => onOpen(item)}>
              <td className="max-w-0 px-4 py-2">
                <button type="button" className="w-full min-w-0 text-left" onClick={(e) => {
                  e.stopPropagation();
                  onOpen(item);
                }}>
                  <ItemName item={item} />
                </button>
              </td>
              <td className="hidden px-3 py-2 whitespace-nowrap @2xl:table-cell">
                <span className="num text-muted-foreground">{item.soldOn ? formatDateLong(item.soldOn) : ""}</span>
                <div className="text-[11px] text-muted-foreground">{item.longTerm ? "held over a year" : "held a year or less"}</div>
              </td>
              <td className="hidden px-3 py-2 text-right @2xl:table-cell">
                <Money cents={(item.salePriceCents ?? 0) - (item.sellingCostsCents ?? 0)} currency={currency} />
              </td>
              <td className="px-4 py-2 text-right">
                <Money cents={item.gain} currency={currency} tone="flow" signDisplay="exceptZero" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CollectionsView({
  scope,
  collections,
  selectedId,
  currency,
  today,
  scan,
}: {
  scope: Scope;
  collections: CollectionView[];
  selectedId: string | null;
  currency: string;
  today: string;
  scan: ScanOptions;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<{ itemId: string | null } | null>(null);
  const selected = collections.find((c) => c.id === selectedId) ?? null;
  const held = selected?.items.filter((i) => !i.soldOn) ?? [];
  // Newest sale first.
  const sold = (selected?.items.filter((i) => i.soldOn) ?? []).sort((a, b) => (a.soldOn! < b.soldOn! ? 1 : a.soldOn! > b.soldOn! ? -1 : 0));
  const openItem = open?.itemId ? (selected?.items.find((i) => i.id === open.itemId) ?? null) : null;

  const newButton = (
    <Button size="sm" variant={collections.length ? "outline" : "default"} onClick={() => setCreating(true)}>
      <Plus /> New collection
    </Button>
  );
  const count = collections.length;
  const header = (
    <>
      <PageHeader
        title="Investments"
        description={`${SCOPE_LABELS[scope]} · ${count} collection${count === 1 ? "" : "s"}`}
        actions={count ? newButton : undefined}
      />
      <InvestmentsNav />
    </>
  );
  const dialogs = (
    <>
      <NewCollectionDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(id) => {
          setCreating(false);
          router.push(`/investments/collections?c=${id}`, { scroll: false });
        }}
      />
      {/* A new item's dialog opens again once the refreshed page has it, so photos and links can be added. */}
      {selected && open && (open.itemId === null || openItem) && (
        <ItemDialog
          key={open.itemId ?? "new"}
          collection={selected}
          item={openItem}
          currency={currency}
          today={today}
          scan={scan}
          onOpenChange={(o) => !o && setOpen(null)}
          onCreated={(id) => {
            setOpen({ itemId: id });
            router.refresh();
          }}
        />
      )}
    </>
  );

  if (!count) {
    return (
      <>
        {header}
        <Empty className="rounded-xl border border-hairline bg-card">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Gem />
            </EmptyMedia>
            <EmptyTitle>No collections {scope === "all" ? "yet" : "in this scope"}</EmptyTitle>
            <EmptyDescription>
              Trading cards, coins, gold and silver, sealed boxes: things you hold as an investment. Each collection is an account worth what its
              items are, so it counts in net worth, shared or personal like any other.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>{newButton}</EmptyContent>
        </Empty>
        {dialogs}
      </>
    );
  }

  return (
    <>
      {header}

      {count > 1 && (
        <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {collections.map((c) => (
            <Link
              key={c.id}
              href={`/investments/collections?c=${c.id}`}
              scroll={false}
              aria-current={c.id === selected?.id ? "page" : undefined}
              className={cn(
                "min-w-0 rounded-xl border bg-card px-4 py-3 transition-colors hover:bg-muted/40",
                c.id === selected?.id ? "border-primary/60 ring-1 ring-primary/30" : "border-hairline",
              )}
            >
              <div className="truncate text-sm font-medium">{c.name}</div>
              <div className="mt-0.5 flex items-baseline justify-between gap-2">
                <Money cents={c.totals.value} currency={currency} hideCents className="text-base font-semibold" />
                <span className="num text-xs text-muted-foreground">
                  {c.totals.held} item{c.totals.held === 1 ? "" : "s"}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {selected && (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-base font-semibold">{selected.name}</h2>
              <Badge variant="secondary">{selected.visibility === "shared" ? "Shared" : "Personal"}</Badge>
              {!selected.canEdit && <Badge variant="outline">View only</Badge>}
            </div>
            {selected.canEdit && (
              <Button size="sm" onClick={() => setOpen({ itemId: null })}>
                <Plus /> Add item
              </Button>
            )}
          </div>

          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Worth" hint={heldHint(selected.totals.held, selected.totals.units)}>
              <Money cents={selected.totals.value} currency={currency} hideCents />
            </Stat>
            <Stat label="Cost" hint="with shipping, grading and tax">
              <Money cents={selected.totals.basis} currency={currency} hideCents />
            </Stat>
            <Stat label="Gain if sold at worth" hint="worth − cost of what's held">
              <Money cents={selected.totals.unrealized} currency={currency} hideCents tone="flow" signDisplay="exceptZero" />
            </Stat>
            <Stat label="Gain on sales" hint={`${selected.totals.sold} sold`}>
              <Money cents={selected.totals.realized} currency={currency} hideCents tone="flow" signDisplay="exceptZero" />
            </Stat>
          </div>

          {held.length ? (
            <HeldTable items={held} currency={currency} onOpen={(i) => setOpen({ itemId: i.id })} />
          ) : (
            <div className="rounded-xl border border-dashed border-hairline px-4 py-8 text-center text-sm text-muted-foreground">
              {selected.items.length ? "Everything in this collection has been sold." : "Nothing in this collection yet."}
              {selected.canEdit && !selected.items.length && " Add the first item: what it is, when you bought it and what it cost."}
            </div>
          )}

          {sold.length > 0 && (
            <section className="mt-8">
              <h3 className="mb-2 text-sm font-semibold">Sold</h3>
              <SoldTable items={sold} currency={currency} onOpen={(i) => setOpen({ itemId: i.id })} />
              <p className="mt-2 text-xs text-muted-foreground">
                Proceeds = what it sold for − selling costs; gain = proceeds − what it cost with its other costs. Each year&apos;s sales are listed on{" "}
                <Link href="/taxes" className="underline underline-offset-2">
                  Taxes
                </Link>
                .
              </p>
            </section>
          )}

          <p className="mt-6 text-xs text-muted-foreground">
            Worth is what you last typed for an item, or what it cost until you do. An item linked to a market price (Pokémon and Magic
            cards, gold, silver, platinum, palladium) can follow it instead: prices are fetched once a day.
          </p>
        </>
      )}
      {dialogs}
    </>
  );
}
