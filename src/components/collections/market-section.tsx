"use client";

import { Bell, TrendingUp, Unlink } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Sparkline } from "@/components/charts/sparkline";
import { Money } from "@/components/common/money";
import { onEnter } from "@/components/common/on-enter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { setItemPriceAlertAction, setItemPricingAction } from "@/lib/actions/collections";
import { callAction } from "@/lib/call-action";
import type { CollectionItemView } from "@/lib/data/collections";
import { formatDateShort } from "@/lib/dates";
import {
  CARD_SOURCE_LABELS,
  cardPricingInput,
  fineOunceMicro,
  METAL_LABELS,
  METALS,
  parsePurity,
  pricingInputOf,
  PricingInputError,
  type CardSource,
  type Metal,
} from "@/lib/finance/collectible-prices";
import { CollectionInputError, parseItemMoney } from "@/lib/finance/collections";
import { centsToDecimalString } from "@/lib/money";
import { CardSearch } from "./card-search";

type Source = CardSource | "metal";
const SOURCE_LABELS: Record<Source, string> = { ...CARD_SOURCE_LABELS, metal: "Gold, silver, platinum, palladium" };

/** "0.999 oz" from millionths of an ounce, without trailing zeros. */
const ounces = (micro: number) => `${(micro / 1_000_000).toFixed(6).replace(/\.?0+$/, "")} oz`;

function Finder({ item, onDone }: { item: CollectionItemView; onDone: () => void }) {
  const router = useRouter();
  const [source, setSource] = useState<Source>(item.kind === "coin" || item.kind === "bullion" ? "metal" : "tcgdex");
  const [metal, setMetal] = useState<Metal>("gold");
  const [weight, setWeight] = useState("1");
  const [unit, setUnit] = useState<"oz" | "g">("oz");
  const [purity, setPurity] = useState(item.kind === "coin" ? "0.9" : "0.999");
  const [follow, setFollow] = useState(true);
  const [pending, startTransition] = useTransition();

  let fine: number | null = null;
  let metalProblem: string | null = null;
  if (source === "metal") {
    try {
      fine = fineOunceMicro(weight, unit, parsePurity(purity));
    } catch (err) {
      metalProblem = err instanceof PricingInputError ? err.message : "Check the weight and purity.";
    }
  }

  function link(pricing: Parameters<typeof setItemPricingAction>[0]["pricing"]) {
    startTransition(async () => {
      const res = await callAction(() => setItemPricingAction({ itemId: item.id, pricing, follow }));
      if (res.ok) {
        toast.success(follow ? "Linked: its worth follows the market price." : "Linked to the market price.");
        router.refresh();
        onDone();
      } else toast.error(res.error);
    });
  }

  return (
    <div className="grid gap-3 rounded-md border border-hairline p-3">
      <Select
        value={source}
        onValueChange={(v) => setSource(v as Source)}
      >
        <SelectTrigger className="w-full" aria-label="Price from">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(SOURCE_LABELS) as Source[]).map((s) => (
            <SelectItem key={s} value={s}>
              {SOURCE_LABELS[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {source === "metal" ? (
        <div className="grid grid-cols-2 gap-2" onKeyDown={onEnter(() => !pending && fine !== null && link({ source: "metal", metal, weight, unit, purity }))}>
          <Select value={metal} onValueChange={(v) => setMetal(v as Metal)}>
            <SelectTrigger className="w-full" aria-label="Metal">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {METALS.map((m) => (
                <SelectItem key={m} value={m}>
                  {METAL_LABELS[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2">
            <Input aria-label="Weight of one" inputMode="decimal" className="num" value={weight} onChange={(e) => setWeight(e.target.value)} />
            <Select value={unit} onValueChange={(v) => setUnit(v as "oz" | "g")}>
              <SelectTrigger className="w-full" aria-label="Unit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="oz">oz t</SelectItem>
                <SelectItem value="g">g</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Input aria-label="Purity" className="num" value={purity} onChange={(e) => setPurity(e.target.value)} placeholder="0.999 or 90%" />
          <p className="self-center text-xs text-muted-foreground">{fine !== null ? `${ounces(fine)} of pure ${metal} in one` : metalProblem}</p>
          <p className="col-span-2 text-[11px] text-muted-foreground">
            Priced from the front-month COMEX/NYMEX futures, which track spot closely. Worth = pure weight × price; dealer premiums and a coin&apos;s collector value aren&apos;t in it.
          </p>
        </div>
      ) : (
        <CardSearch
          key={source}
          source={source}
          target={{ itemId: item.id }}
          seed={{ name: item.name, number: item.number ?? "", setCode: "", hits: null }}
          actionLabel="Link"
          showPrices
          busy={pending}
          onPick={(hit, p) => p && link(cardPricingInput(hit.source, hit.cardId, p.variant))}
        />
      )}

      <label className="flex items-center gap-2 text-xs">
        <Switch checked={follow} onCheckedChange={setFollow} aria-label="Worth follows the market" />
        Its worth follows the market price (updated daily)
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {source === "metal" && (
          <Button type="button" size="xs" disabled={pending || fine === null} onClick={() => link({ source: "metal", metal, weight, unit, purity })}>
            {pending && <Spinner />} Link
          </Button>
        )}
      </div>
    </div>
  );
}

function AlertForm({ item }: { item: CollectionItemView }) {
  const router = useRouter();
  const mine = item.myAlert;
  const [above, setAbove] = useState(mine?.above ? centsToDecimalString(mine.above) : "");
  const [below, setBelow] = useState(mine?.below ? centsToDecimalString(mine.below) : "");
  const [pending, startTransition] = useTransition();
  let problem: string | null = null;
  try {
    const a = parseItemMoney(above, "Above", null);
    const b = parseItemMoney(below, "Below", null);
    if (a === 0 || b === 0) problem = "An alert needs a price above $0.00.";
    if (a !== null && b !== null && b >= a) problem ??= "The lower price has to be under the higher one.";
  } catch (err) {
    problem = err instanceof CollectionInputError ? err.message : "Check the prices.";
  }
  const changed = above.trim() !== (mine?.above ? centsToDecimalString(mine.above) : "") || below.trim() !== (mine?.below ? centsToDecimalString(mine.below) : "");

  function save(clear = false) {
    startTransition(async () => {
      const res = await callAction(() => setItemPriceAlertAction({ itemId: item.id, above: clear ? "" : above, below: clear ? "" : below }));
      if (res.ok) {
        toast.success(clear || (!above.trim() && !below.trim()) ? "Alert removed." : "Alert saved.");
        if (clear) {
          setAbove("");
          setBelow("");
        }
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <div
      className="grid gap-1.5"
      onKeyDown={onEnter(() => !pending && !problem && changed && save())}
      data-unsaved={changed ? "Press Save alert for the prices you typed, or put them back, then save." : undefined}
    >
      <div className="flex items-center gap-1.5 text-xs">
        <Bell className="size-3.5 text-muted-foreground" />
        <span>Tell me when one is worth</span>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-xs">
        <span className="text-muted-foreground">at or above</span>
        <Input aria-label="At or above" inputMode="decimal" className="num h-7" placeholder="0.00" value={above} onChange={(e) => setAbove(e.target.value)} />
        <span className="text-muted-foreground">or below</span>
        <Input aria-label="At or below" inputMode="decimal" className="num h-7" placeholder="0.00" value={below} onChange={(e) => setBelow(e.target.value)} />
      </div>
      {problem && (above.trim() || below.trim()) && <p className="text-xs text-destructive">{problem}</p>}
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">Only you see your alert. One notice each time the daily price crosses it.</p>
        <div className="flex gap-1">
          {mine && (
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={() => save(true)}>
              Remove
            </Button>
          )}
          <Button type="button" size="xs" variant="outline" disabled={pending || !!problem || !changed} onClick={() => save()}>
            {pending && <Spinner />} Save alert
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The market price an item is linked to (a card's or a metal's), its recent prices, and the viewer's own alert. */
export function MarketSection({ item, canEdit, currency }: { item: CollectionItemView; canEdit: boolean; currency: string }) {
  const router = useRouter();
  const [finding, setFinding] = useState(false);
  const [pending, startTransition] = useTransition();
  const state = item.pricing;
  if (item.soldOn) return null;
  if (currency !== "USD") return null;
  if (!state && !canEdit) return null;

  function setFollow(follow: boolean) {
    if (!state) return;
    startTransition(async () => {
      const res = await callAction(() => setItemPricingAction({ itemId: item.id, pricing: pricingInputOf(state.pricing), follow }));
      if (res.ok) router.refresh();
      else toast.error(res.error);
    });
  }
  function unlink() {
    startTransition(async () => {
      const res = await callAction(() => setItemPricingAction({ itemId: item.id, pricing: null, follow: false }));
      if (res.ok) {
        toast.success("Unlinked. Its worth stays as recorded.");
        router.refresh();
      } else toast.error(res.error);
    });
  }

  const p = state?.pricing;
  const what = p ? (p.source === "metal" ? `${METAL_LABELS[p.metal]} · ${ounces(p.fineOzMicro)} pure in one` : p.label) : null;
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>Market price</Label>
        {canEdit && state && !finding && (
          <span className="flex gap-1">
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={() => setFinding(true)}>
              Change…
            </Button>
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={unlink}>
              <Unlink /> Unlink
            </Button>
          </span>
        )}
        {canEdit && !state && !finding && (
          <Button type="button" size="xs" variant="ghost" onClick={() => setFinding(true)}>
            <TrendingUp /> Link to a market price…
          </Button>
        )}
      </div>
      {finding ? (
        <Finder item={item} onDone={() => setFinding(false)} />
      ) : state ? (
        <div className="grid gap-2 text-xs">
          <p className="truncate text-muted-foreground" title={what ?? undefined}>
            {what}
          </p>
          {item.market ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                One: <Money cents={item.market.per} currency="USD" className="text-xs" />
                {item.quantity > 1 && (
                  <>
                    {" "}
                    · all {item.quantity}: <Money cents={item.market.per * item.quantity} currency="USD" className="text-xs" />
                  </>
                )}
              </span>
              <span className={item.market.stale ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}>
                {item.market.stale ? "last priced" : "priced"} <span className="num">{formatDateShort(item.market.day)}</span>
              </span>
              <Sparkline points={item.market.history.map((h) => h.cents)} label={`Price of one over the last ${item.market.history.length} priced days`} className="text-muted-foreground" />
            </div>
          ) : (
            <p className="text-muted-foreground">No price yet: the catalog lists none for it today. The daily update tries again.</p>
          )}
          {canEdit ? (
            <label className="flex items-center gap-2">
              <Switch checked={state.follow} disabled={pending} onCheckedChange={setFollow} aria-label="Worth follows the market" />
              Its worth follows the market price (updated daily)
            </label>
          ) : (
            <p className="text-muted-foreground">{state.follow ? "Its worth follows the market price." : "Its worth is typed in; the market price is shown only."}</p>
          )}
          <AlertForm key={`${item.myAlert?.above}:${item.myAlert?.below}`} item={item} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Link a Pokémon or Magic card, or gold or silver by weight, and its worth can follow the market every day.</p>
      )}
    </div>
  );
}
