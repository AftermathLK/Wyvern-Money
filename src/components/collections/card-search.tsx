"use client";

import { ImageOff, Search } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { cardPrintingsAction, searchCardPricesAction, type CardPrinting } from "@/lib/actions/collections";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import { cardImageSrc } from "@/lib/finance/card-images";
import { cardQueryProblem } from "@/lib/finance/card-scan";
import type { CardSource } from "@/lib/finance/collectible-prices";
import type { CardHit } from "@/lib/market/card-prices";

/** What the search starts with: typed, read off a photo, or the item's own name and number. */
export interface CardSeed {
  name: string;
  number: string;
  setCode: string;
  hits: CardHit[] | null;
  /** The person's own photo (an object URL), shown beside the matches. */
  photo?: string | null;
  /** The first of `hits` fits what the photo was read as. */
  best?: boolean;
  /** The household's AI read the photo (it was sent there), not this device. */
  aiRead?: boolean;
}

/** A catalog card's picture, through this server; a plain box where the catalog has none or it doesn't load. */
function CardPicture({ hit, size, className }: { hit: CardHit; size: "low" | "high"; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!hit.image || failed) {
    return (
      <span className={`grid aspect-[63/88] place-items-center rounded-md bg-muted text-muted-foreground ${className ?? ""}`}>
        <ImageOff className="size-4" aria-hidden />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- passed through this server, not an optimizable asset
    <img
      src={cardImageSrc(hit.source, hit.image, size)}
      alt={`${hit.name}, ${hit.setName} ${hit.number}`}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={`aspect-[63/88] w-full rounded-md bg-muted object-cover ${className ?? ""}`}
    />
  );
}

/** The person's photo beside a card, for telling them apart. */
function YourPhoto({ src, className }: { src: string; className?: string }) {
  return (
    <figure className={`grid gap-1 ${className ?? ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a photo on this device (object URL) */}
      <img src={src} alt="Your photo" className="aspect-[63/88] w-full rounded-md bg-muted object-cover" />
      <figcaption className="text-center text-[11px] text-muted-foreground">Your photo</figcaption>
    </figure>
  );
}

/**
 * Find a card in TCGdex (Pokémon) or Scryfall (Magic) by its name, or by what's printed on it: "123/182" for Pokémon,
 * the set code and number for Magic. With `showPrices`, a picked card lists its printings with today's price, each with
 * the `actionLabel` button; without, picking a card is enough. Only what's typed is sent.
 */
export function CardSearch({
  source,
  target,
  seed,
  actionLabel,
  showPrices,
  detailsOnly,
  onPick,
  busy,
}: {
  source: CardSource;
  target: { itemId: string } | { accountId: string };
  seed: CardSeed;
  actionLabel: string;
  showPrices: boolean;
  /** A button under the printings to take the card without a price link. */
  detailsOnly?: string;
  onPick: (hit: CardHit, printing: CardPrinting | null, typedNumber: string) => void;
  busy?: boolean;
}) {
  const [name, setName] = useState(seed.name);
  const [number, setNumber] = useState(seed.number);
  const [setCode, setSetCode] = useState(seed.setCode);
  const [hits, setHits] = useState<CardHit[] | null>(seed.hits);
  const [best, setBest] = useState(!!seed.best && !!seed.hits?.length);
  const photo = seed.photo ?? null;
  const pictures = !!hits?.some((h) => h.image);
  const [card, setCard] = useState<{ hit: CardHit; printings: CardPrinting[] } | null>(null);
  const [pending, startTransition] = useTransition();
  const problem = cardQueryProblem({ source, name, number, setCode });
  const working = pending || !!busy;

  function search() {
    if (problem) return;
    startTransition(async () => {
      setCard(null);
      const res = await callAction(() => searchCardPricesAction({ ...target, source, name, number, setCode: source === "scryfall" ? setCode : "" }), NO_ANSWER_READ);
      if (res.ok) {
        setHits(res.data);
        setBest(false);
      } else toast.error(res.error);
    });
  }
  function pick(hit: CardHit) {
    if (!showPrices) return onPick(hit, null, number);
    startTransition(async () => {
      const res = await callAction(() => cardPrintingsAction({ ...target, source: hit.source, cardId: hit.cardId }), NO_ANSWER_READ);
      if (res.ok) setCard({ hit, printings: res.data.printings });
      else toast.error(res.error);
    });
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      search();
    }
  };

  return (
    <div className="grid gap-2">
      <div
        className={
          source === "scryfall"
            ? "grid grid-cols-[4.5rem_minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_5rem_auto]"
            : "grid grid-cols-[minmax(0,1fr)_6rem_auto] gap-2"
        }
      >
        <Input
          aria-label="Card name"
          placeholder="Name"
          className={source === "scryfall" ? "col-span-3 sm:col-span-1" : undefined}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={enter}
        />
        {source === "scryfall" && (
          <Input aria-label="Set code" placeholder="Set" className="uppercase" maxLength={6} value={setCode} onChange={(e) => setSetCode(e.target.value)} onKeyDown={enter} />
        )}
        <Input
          aria-label="Card number"
          placeholder={source === "tcgdex" ? "123/182" : "Number"}
          className="num"
          value={number}
          onChange={(e) => setNumber(e.target.value)}
          onKeyDown={enter}
        />
        <Button type="button" size="sm" variant="outline" disabled={working || !!problem} onClick={search}>
          {pending && !card ? <Spinner /> : <Search />} Find
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {problem && (name.trim() || number.trim() || setCode.trim())
          ? problem
          : source === "tcgdex"
            ? "Its name, or the number printed at the bottom with the set's count (123/182)."
            : "Its name, or the set code and number printed at the bottom (MOM 123)."}{" "}
        {photo
          ? `Only the name and number above are sent to ${source === "tcgdex" ? "TCGdex" : "Scryfall"}${seed.aiRead ? "." : "; your photo stays on this device."}`
          : `Only what you type is sent to ${source === "tcgdex" ? "TCGdex" : "Scryfall"}.`}
      </p>
      {hits && !card && hits.length > 0 && (pictures || photo) && (
        <div className="grid gap-1.5">
          <p className="text-[11px] text-muted-foreground">
            {best ? "The outlined card fits what was read best. Check it against your photo, then pick it." : photo ? "Pick the card that matches your photo." : "Pick your card."}
          </p>
          <div className={photo ? "grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-2" : "grid"}>
            {photo && <YourPhoto src={photo} />}
            <div className="@container max-h-80 overflow-y-auto rounded-md border border-hairline p-1.5">
              <div className="grid grid-cols-2 gap-1.5 @xs:grid-cols-3 @md:grid-cols-4">
                {hits.map((h, i) => (
                  <button
                    key={h.cardId}
                    type="button"
                    disabled={working}
                    onClick={() => pick(h)}
                    className={cn(
                      "grid min-w-0 content-start gap-1 rounded-md p-1 text-left text-[11px] hover:bg-muted disabled:opacity-60",
                      best && i === 0 && "ring-2 ring-primary",
                    )}
                  >
                    <CardPicture hit={h} size="low" />
                    <span className="truncate">{h.name}</span>
                    <span className="truncate text-muted-foreground">
                      {h.setName} · <span className="num">{h.number}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {hits && !card && !(hits.length > 0 && (pictures || photo)) && (
        <div className="grid max-h-48 gap-0.5 overflow-y-auto rounded-md border border-hairline p-1">
          {hits.length ? (
            hits.map((h) => (
              <button
                key={h.cardId}
                type="button"
                disabled={working}
                onClick={() => pick(h)}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted"
              >
                <span className="truncate">
                  {h.name} <span className="text-muted-foreground">· {h.setName}</span>
                </span>
                <span className="num text-muted-foreground">{h.number}</span>
              </button>
            ))
          ) : (
            <p className="px-2 py-1 text-xs text-muted-foreground">No card found. Check the {name.trim() ? "name" : "number"}, or try the other spelling.</p>
          )}
        </div>
      )}
      {card && (
        <div className="grid gap-1 rounded-md border border-hairline p-2">
          {(photo || card.hit.image) && (
            <div className={photo ? "mb-1 grid grid-cols-2 gap-2 sm:mx-auto sm:w-80" : "mb-1 w-32"}>
              {photo && <YourPhoto src={photo} />}
              <figure className="grid gap-1">
                <CardPicture hit={card.hit} size="high" />
                {photo && <figcaption className="text-center text-[11px] text-muted-foreground">{source === "tcgdex" ? "TCGdex" : "Scryfall"}</figcaption>}
              </figure>
            </div>
          )}
          <p className="truncate text-xs">
            {card.hit.name} · {card.hit.setName} {card.hit.number}
          </p>
          {card.printings.map((p) => (
            <div key={p.variant} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 text-xs">
              <span className="truncate text-muted-foreground">{p.label}</span>
              <span className="num">
                {p.usdCents !== null ? <Money cents={p.usdCents} currency="USD" className="text-xs" /> : "no price"}
                {p.fromEuros && <span className="text-muted-foreground"> (from €)</span>}
              </span>
              <Button type="button" size="xs" variant="outline" disabled={working} onClick={() => onPick(card.hit, p, number)}>
                {actionLabel}
              </Button>
            </div>
          ))}
          {!card.printings.length && <p className="text-xs text-muted-foreground">No prices listed for this card.</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => setCard(null)}>
              Another card
            </button>
            {detailsOnly && (
              <button
                type="button"
                className="text-[11px] text-muted-foreground underline-offset-2 hover:underline"
                disabled={working}
                onClick={() => onPick(card.hit, null, number)}
              >
                {detailsOnly}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
