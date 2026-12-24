"use client";

import { BadgeCheck, Camera, ExternalLink, ImagePlus, Link2, Paperclip, ScanLine, Search, Sparkles, Trash2, Unlink, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Money } from "@/components/common/money";
import { onEnter } from "@/components/common/on-enter";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteCollectionItemAction,
  deleteCollectionPhotoAction,
  findCardFromPhotoAction,
  identifyCardPhotoAction,
  linkCollectionTransactionAction,
  loadCollectionLinkChoicesAction,
  lookupCertAction,
  saveCollectionItemAction,
  sellCollectionItemAction,
  setItemPricingAction,
  unsellCollectionItemAction,
  type CardPrinting,
} from "@/lib/actions/collections";
import { callAction, NO_ANSWER_READ } from "@/lib/call-action";
import type { CollectionItemView, CollectionView, LinkChoice, LinkedTransaction, ScanOptions } from "@/lib/data/collections";
import { formatDateLong, formatDateShort } from "@/lib/dates";
import { certPageUrl, normalizeCert, numberSpellings, parsePrintedNumber } from "@/lib/finance/card-scan";
import { CARD_SOURCE_LABELS, cardPricingInput, CARD_SOURCES, type CardSource, type PricingInput } from "@/lib/finance/collectible-prices";
import {
  checkDay,
  COLLECTIBLE_KINDS,
  COLLECTION_LIMITS,
  CollectionInputError,
  GRADER_LABELS,
  GRADERS,
  itemShown,
  KIND_LABELS,
  parseItemMoney,
  type CollectibleKind,
  type Grader,
} from "@/lib/finance/collections";
import { readCertFromPhoto } from "@/lib/import/barcode";
import { CardReadError, readCardPhoto } from "@/lib/import/card-ocr";
import type { CardHit } from "@/lib/market/card-prices";
import { centsToDecimalString } from "@/lib/money";
import { prepareCardPhoto, prepareReceiptFile, ReceiptFileError } from "@/lib/receipts/prepare";
import { useSaveOnce } from "@/lib/use-save-once";
import { CardSearch, type CardSeed } from "./card-search";
import { photoUrl } from "./collections-view";
import { CostLines } from "./cost-lines";
import { MarketSection } from "./market-section";

const money = (c: number) => (c ? centsToDecimalString(c) : "");

/** The grader's own page for the cert, when it takes the number in its address (opened by the person). */
function certLink(grader: Grader, cert: string) {
  let c: string | null = null;
  try {
    c = normalizeCert(cert);
  } catch {
    return null;
  }
  const url = c ? certPageUrl(grader, c) : null;
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-muted-foreground underline underline-offset-2">
      Check it on {GRADER_LABELS[grader]}&apos;s site <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

function Field({ id, label, hint, children, className }: { id?: string; label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={className ?? "grid gap-1.5"}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Photos({ item, canEdit }: { item: CollectionItemView; canEdit: boolean }) {
  const router = useRouter();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [removing, startRemoving] = useTransition();
  const room = COLLECTION_LIMITS.photos - item.photos.length;

  async function upload(files: File[]) {
    if (!files.length || busy) return;
    if (files.length > room) {
      toast.error(room ? `Only ${room} more can be added (${COLLECTION_LIMITS.photos} at most).` : `This item already has ${COLLECTION_LIMITS.photos} photos.`);
      return;
    }
    setBusy(true);
    let added = 0;
    for (const file of files) {
      try {
        if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) throw new ReceiptFileError(`${file.name}: only photos can be added.`);
        const { blob, name } = await prepareReceiptFile(file);
        const body = new FormData();
        body.set("itemId", item.id);
        body.set("file", blob, name);
        const res = await fetch("/api/collection-photos", { method: "POST", body });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) toast.error(json.error ?? `${file.name} couldn't be added.`);
        else added++;
      } catch (err) {
        toast.error(err instanceof ReceiptFileError ? err.message : `${file.name} couldn't be added.`);
      }
    }
    setBusy(false);
    if (added) {
      toast.success(added === 1 ? "Photo added." : `${added} photos added.`);
      router.refresh();
    }
  }

  function remove(id: string) {
    startRemoving(async () => {
      const res = await callAction(() => deleteCollectionPhotoAction({ id }));
      if (res.ok) router.refresh();
      else toast.error(res.error);
    });
  }

  if (!item.photos.length && !canEdit) return null;
  return (
    <div className="grid gap-2">
      <Label>Photos</Label>
      <div className="flex flex-wrap gap-2">
        {item.photos.map((p) => (
          <div key={p.id} className="relative">
            <a href={photoUrl(p.id)} target="_blank" rel="noreferrer" title={p.fileName}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a private file behind the session, not an optimizable asset */}
              <img src={photoUrl(p.id)} alt={p.fileName} loading="lazy" className="size-20 rounded-md border border-hairline object-cover" />
            </a>
            {canEdit && (
              <button
                type="button"
                aria-label={`Remove ${p.fileName}`}
                disabled={removing}
                onClick={() => remove(p.id)}
                className="absolute -top-1.5 -right-1.5 rounded-full border border-hairline bg-background p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        ))}
        {canEdit && room > 0 && (
          <Button type="button" variant="outline" className="size-20 flex-col gap-1 text-xs" disabled={busy} onClick={() => picker.current?.click()}>
            {busy ? <Spinner /> : <ImagePlus />} Add
          </Button>
        )}
      </div>
      <input
        ref={picker}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void upload(files);
        }}
      />
      {canEdit && <p className="text-[11px] text-muted-foreground">Photos are shrunk and their location data removed before they leave this device.</p>}
    </div>
  );
}

function LinkedLine({ link, currency }: { link: LinkedTransaction; currency: string }) {
  if (!link.visible) return <p className="text-xs text-muted-foreground">Linked to a transaction in an account you can&apos;t see.</p>;
  return (
    <div className="grid gap-1 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground">
        <span className="num">{formatDateLong(link.date)}</span>
        <span>·</span>
        <span className="truncate text-foreground">{link.payee}</span>
        <span>·</span>
        <span className="truncate">{link.accountName}</span>
        <span>·</span>
        <Money cents={link.amountCents} currency={currency} tone="flow" className="text-xs" />
      </div>
      {link.receipts.map((r) => (
        <a key={r.id} href={`/api/receipts/${r.id}`} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 underline-offset-2 hover:underline">
          <Paperclip className="size-3 shrink-0" />
          <span className="truncate">{r.fileName}</span>
        </a>
      ))}
    </div>
  );
}

function LinkSection({
  item,
  which,
  canEdit,
  currency,
}: {
  item: CollectionItemView;
  which: "purchase" | "sale";
  canEdit: boolean;
  currency: string;
}) {
  const router = useRouter();
  const link = which === "purchase" ? item.purchase : item.sale;
  const [choices, setChoices] = useState<LinkChoice[] | null>(null);
  const [pending, startTransition] = useTransition();

  function load() {
    startTransition(async () => {
      const res = await callAction(() => loadCollectionLinkChoicesAction({ id: item.id, which }), NO_ANSWER_READ);
      if (res.ok) setChoices(res.data);
      else toast.error(res.error);
    });
  }
  function set(transactionId: string | null) {
    startTransition(async () => {
      const res = await callAction(() => linkCollectionTransactionAction({ id: item.id, which, transactionId }));
      if (res.ok) {
        setChoices(null);
        toast.success(transactionId ? "Linked." : "Unlinked.");
        router.refresh();
      } else toast.error(res.error);
    });
  }

  const label = which === "purchase" ? "The purchase" : "The sale's deposit";
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        {canEdit &&
          (link ? (
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={() => set(null)}>
              <Unlink /> Unlink
            </Button>
          ) : (
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={load}>
              {pending ? <Spinner /> : <Link2 />} Link a transaction…
            </Button>
          ))}
      </div>
      {link ? (
        <LinkedLine link={link} currency={currency} />
      ) : (
        <p className="text-xs text-muted-foreground">
          {which === "purchase" ? "Not linked. Linking it shows the transaction's receipts here." : "Not linked to a deposit."}
        </p>
      )}
      {choices && (
        <div className="grid max-h-56 gap-1 overflow-y-auto rounded-md border border-hairline p-1">
          {choices.length ? (
            choices.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={pending}
                onClick={() => set(c.id)}
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
              >
                <span className="num text-muted-foreground">{formatDateShort(c.date)}</span>
                <span className="truncate">
                  {c.payee} <span className="text-muted-foreground">· {c.accountName}</span>
                </span>
                <Money cents={c.amountCents} currency={currency} tone="flow" className="text-xs" />
              </button>
            ))
          ) : (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              Nothing {which === "purchase" ? "going out" : "coming in"} within 30 days of that date in your accounts.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SaleSection({ item, canEdit, currency, today, onDone }: { item: CollectionItemView; canEdit: boolean; currency: string; today: string; onDone: () => void }) {
  const router = useRouter();
  const [selling, setSelling] = useState(false);
  const [soldOn, setSoldOn] = useState(today);
  const [price, setPrice] = useState("");
  const [costs, setCosts] = useState("");
  const [qty, setQty] = useState(String(item.quantity));
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();

  let problem: string | null = null;
  try {
    checkDay(soldOn, "Sold", today);
    if (soldOn < item.boughtOn) problem = "It can't be sold before it was bought.";
    if (parseItemMoney(price, "Sale price", null) === null) problem ??= "Enter what it sold for.";
    parseItemMoney(costs, "Selling costs");
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1 || n > item.quantity) problem ??= `How many: 1 to ${item.quantity}.`;
  } catch (err) {
    problem = err instanceof CollectionInputError ? err.message : "Check the sale.";
  }

  function sell() {
    if (problem) return;
    startTransition(async () => {
      const res = await saveOnce((saveId) => sellCollectionItemAction({ id: item.id, soldOn, price, sellingCosts: costs, quantity: Number(qty) }, saveId));
      if (res.ok) {
        toast.success(Number(qty) < item.quantity ? `${qty} of ${item.quantity} marked as sold; the rest stays.` : "Marked as sold.");
        router.refresh();
        onDone();
      } else toast.error(res.error);
    });
  }
  function unsell() {
    startTransition(async () => {
      const res = await callAction(() => unsellCollectionItemAction({ id: item.id }));
      if (res.ok) {
        toast.success("It counts as held again.");
        router.refresh();
      } else toast.error(res.error);
    });
  }

  if (item.soldOn) {
    return (
      <div className="grid gap-2 rounded-lg border border-hairline p-3">
        <div className="flex items-center justify-between gap-2">
          <Label>Sold</Label>
          {canEdit && (
            <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={unsell}>
              Not sold after all
            </Button>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">On</dt>
          <dd className="num text-right">
            {formatDateLong(item.soldOn)} · {item.longTerm ? "held over a year" : "held a year or less"}
          </dd>
          <dt className="text-muted-foreground">For</dt>
          <dd className="text-right">
            <Money cents={item.salePriceCents ?? 0} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">Selling costs</dt>
          <dd className="text-right">
            <Money cents={item.sellingCostsCents ?? 0} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">Cost</dt>
          <dd className="text-right">
            <Money cents={item.costCents} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">Other costs</dt>
          <dd className="text-right">
            <Money cents={item.otherCostsCents} currency={currency} />
          </dd>
          <dt className="text-muted-foreground">Cost with its other costs</dt>
          <dd className="text-right">
            <Money cents={item.basis} currency={currency} />
          </dd>
          <dt className="font-medium">Gain</dt>
          <dd className="text-right font-medium">
            <Money cents={item.gain} currency={currency} tone="flow" signDisplay="exceptZero" />
          </dd>
        </dl>
        <CostLines item={item} kind="selling" canEdit={canEdit} currency={currency} today={today} />
        <LinkSection item={item} which="sale" canEdit={canEdit} currency={currency} />
      </div>
    );
  }
  if (!canEdit) return null;
  if (!selling) {
    return (
      <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setSelling(true)}>
        Mark as sold…
      </Button>
    );
  }
  return (
    <div
      className="grid gap-3 rounded-lg border border-hairline p-3"
      onKeyDown={onEnter(() => !pending && sell())}
      data-unsaved={price.trim() || costs.trim() ? "Press Mark as sold for the sale you typed, or Cancel it, then save." : undefined}
    >
      <Label>Mark as sold</Label>
      <div className="grid grid-cols-2 gap-3">
        <Field id="sold-on" label="Sold on">
          <Input id="sold-on" type="date" className="num" max={today} min={item.boughtOn} value={soldOn} onChange={(e) => setSoldOn(e.target.value)} />
        </Field>
        {item.quantity > 1 && (
          <Field id="sold-qty" label={`How many (of ${item.quantity})`}>
            <Input id="sold-qty" inputMode="numeric" className="num" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
        )}
        <Field id="sold-price" label="Sold for" hint="What the buyer paid.">
          <Input id="sold-price" inputMode="decimal" className="num" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" />
        </Field>
        <Field id="sold-costs" label="Selling costs" hint="Platform fees, shipping.">
          <Input id="sold-costs" inputMode="decimal" className="num" value={costs} onChange={(e) => setCosts(e.target.value)} placeholder="0.00" />
        </Field>
      </div>
      {problem && (price.trim() || problem !== "Enter what it sold for.") && <p className="text-xs text-destructive">{problem}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setSelling(false)}>
          Cancel
        </Button>
        <Button type="button" size="sm" disabled={pending || !!problem} onClick={sell}>
          {pending && <Spinner />} Mark as sold
        </Button>
      </div>
    </div>
  );
}

/** Add an item to a collection, or see and change one: details, photos, the purchase and the sale. */
export function ItemDialog({
  collection,
  item,
  currency,
  today,
  scan,
  onOpenChange,
  onCreated,
}: {
  collection: CollectionView;
  item: CollectionItemView | null;
  currency: string;
  today: string;
  scan: ScanOptions;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const router = useRouter();
  const canEdit = collection.canEdit;
  /** What the form began with: the page behind it reads the item again, and what somebody else changed meanwhile must not pass for it. */
  const [began] = useState(() => item && itemShown(item, item.costs.some((c) => c.kind === "other")));
  const [kind, setKind] = useState<CollectibleKind>(item?.kind ?? "card");
  const [name, setName] = useState(item?.name ?? "");
  const [setName_, setSetName] = useState(item?.setName ?? "");
  const [number, setNumber] = useState(item?.number ?? "");
  const [grade, setGrade] = useState(item?.grade ?? "");
  const [grader, setGrader] = useState<Grader | "">(item?.grader ?? "");
  const [cert, setCert] = useState(item?.certNumber ?? "");
  const [finding, setFinding] = useState<{ source: CardSource; seed: CardSeed; key: number } | null>(null);
  const [picked, setPicked] = useState<{ pricing: PricingInput; label: string } | null>(null);
  const [reading, setReading] = useState<"label" | "photo" | "ai" | null>(null);
  const [progress, setProgress] = useState(0);
  /** The card photo being matched: the file (for asking the AI) and its small copy shown beside the matches. */
  const [photo, setPhoto] = useState<{ file: File; preview: string } | null>(null);
  const preview = useRef<string | null>(null);
  const labelPicker = useRef<HTMLInputElement>(null);
  const photoPicker = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      if (preview.current) URL.revokeObjectURL(preview.current);
    },
    [],
  );
  const [quantity, setQuantity] = useState(String(item?.quantity ?? 1));
  const [boughtOn, setBoughtOn] = useState(item?.boughtOn ?? today);
  const [cost, setCost] = useState(item ? money(item.costCents) : "");
  const [otherCosts, setOtherCosts] = useState(item ? money(item.otherCostsCents) : "");
  const [worth, setWorth] = useState(item && !item.soldOn ? money(item.value) : "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, startTransition] = useTransition();
  const saveOnce = useSaveOnce();
  const sold = !!item?.soldOn;
  const following = !!item?.pricing?.follow && !sold;
  const costLines = item?.costs.filter((c) => c.kind === "other") ?? [];

  let problem: string | null = null;
  try {
    if (!name.trim()) problem = "Give it a name.";
    const n = Number(quantity);
    if (!Number.isInteger(n) || n < 1 || n > COLLECTION_LIMITS.quantity) problem ??= "Quantity is a whole number, 1 or more.";
    checkDay(boughtOn, "Bought", today);
    if (item?.soldOn && boughtOn > item.soldOn) problem ??= "It was sold before that date.";
    parseItemMoney(cost, "Cost");
    parseItemMoney(otherCosts, "Other costs");
    parseItemMoney(worth, "Worth today", null);
    const c = normalizeCert(cert);
    if (c && !grader) problem ??= "Pick who graded it, or clear the cert number.";
    if (c && n !== 1) problem ??= "A slab with a cert number is one item: set the quantity to 1.";
  } catch (err) {
    problem ??= err instanceof CollectionInputError ? err.message : "Check the details.";
  }

  function save() {
    if (problem) return;
    startTransition(async () => {
      const res = await saveOnce((saveId) => saveCollectionItemAction({
        id: item?.id,
        accountId: collection.id,
        kind,
        name,
        setName: setName_,
        number,
        grade,
        grader,
        cert,
        quantity: Number(quantity),
        boughtOn,
        cost,
        otherCosts,
        worth: sold || following ? "" : worth,
        notes,
        shown: began ?? undefined,
      }, saveId));
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (item) {
        toast.success("Saved.");
        router.refresh();
        onOpenChange(false);
      } else {
        toast.success(`${name.trim()} added.`);
        if (picked) {
          const linked = await callAction(() => setItemPricingAction({ itemId: res.data.id, pricing: picked.pricing, follow: true }));
          if (!linked.ok) toast.error(`Added, but its market price wasn't linked: ${linked.error}`);
        }
        onCreated(res.data.id);
      }
    });
  }

  /** A card found in the catalog fills in its details (and, with a printing, its price link once added). */
  function takePick(hit: CardHit, printing: CardPrinting | null, typedNumber: string) {
    const typed = parsePrintedNumber(typedNumber);
    const same = typed?.total && numberSpellings(typed).includes(hit.number.toUpperCase());
    setKind("card");
    setName(hit.name);
    setSetName(hit.setName);
    setNumber(same ? `${hit.number}/${typed.total}` : hit.number);
    setPicked(printing && currency === "USD" ? { pricing: cardPricingInput(hit.source, hit.cardId, printing.variant), label: printing.label } : null);
    closeFinder();
  }
  /** Keep a new photo's copy, letting go of the last one. */
  function keepPhoto(next: { file: File; preview: string } | null) {
    if (preview.current && preview.current !== next?.preview) URL.revokeObjectURL(preview.current);
    preview.current = next?.preview ?? null;
    setPhoto(next);
  }
  function closeFinder() {
    setFinding(null);
    keepPhoto(null);
  }
  function openFinder(source: CardSource, seed?: CardSeed) {
    setFinding((f) => ({ source, seed: seed ?? { name: name.trim(), number: number.trim(), setCode: "", hits: null }, key: (f?.key ?? 0) + 1 }));
  }

  async function scanLabel(file: File) {
    setReading("label");
    try {
      const read = await readCertFromPhoto(file);
      if (!read) return void toast.error("No cert barcode found in that photo. Hold the label flat and close, or type the number.");
      setCert(read.cert);
      if (read.grader) setGrader(read.grader);
      toast.success(read.grader ? `${GRADER_LABELS[read.grader]} cert ${read.cert} read from the label.` : `Cert ${read.cert} read from the label. Pick who graded it.`);
    } catch (err) {
      toast.error(err instanceof ReceiptFileError ? err.message : "That photo couldn't be read.");
    } finally {
      setReading(null);
    }
  }
  function lookUp() {
    if (grader !== "psa") return;
    startTransition(async () => {
      const res = await callAction(() => lookupCertAction({ accountId: collection.id, grader, cert }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const d = res.data;
      setKind(d.kind);
      setName(d.name);
      setSetName(d.setName);
      setNumber(d.number);
      setGrade(d.grade);
      setCert(d.cert);
      setQuantity("1");
      toast.success("Filled in from PSA. Check it before saving.");
    });
  }
  /** Read a card photo on this device, then search the catalog with what it says (the photo itself isn't sent). */
  async function readPhoto(file: File) {
    setReading("photo");
    setProgress(0);
    try {
      const read = await readCardPhoto(file, setProgress);
      keepPhoto({ file, preview: read.preview });
      const r = read.reading;
      const seed = { name: r.name, number: r.number, setCode: r.setCode, hits: null, photo: read.preview };
      if (!r.name && !r.number) {
        openFinder(r.source ?? "tcgdex", seed);
        return void toast.message(
          `Couldn't make out the card's name or number. Type them, or try a closer, sharper photo${scan.aiPhotos ? ", or ask the AI" : ""}.`,
        );
      }
      const res = await callAction(() => findCardFromPhotoAction({ accountId: collection.id, reading: r }), NO_ANSWER_READ);
      if (!res.ok) {
        openFinder(r.source ?? "tcgdex", seed);
        return void toast.error(res.error);
      }
      const { source, hits, best } = res.data;
      openFinder(source, { ...seed, hits: hits.length ? hits : null, best });
      if (!hits.length) toast.message("Read the photo but found no card yet. Check the name or number, then Find.");
    } catch (err) {
      toast.error(err instanceof CardReadError ? err.message : "That photo couldn't be read.");
    } finally {
      setReading(null);
    }
  }
  /** The same photo read by the household's AI instead (opt-in): the photo goes to the AI, shrunk and without metadata. */
  async function askAi() {
    if (!photo) return;
    setReading("ai");
    try {
      const shrunk = await prepareCardPhoto(photo.file);
      const res = await callAction(() => identifyCardPhotoAction({ accountId: collection.id, photo: shrunk }), NO_ANSWER_READ);
      if (!res.ok) return void toast.error(res.error);
      const { guess, source, hits } = res.data;
      openFinder(source, { name: guess.name, number: guess.number, setCode: guess.setCode, hits: hits.length ? hits : null, photo: photo.preview, aiRead: true });
      if (!hits.length) toast.message("The AI read the photo but no card was found yet. Check the name or number, then Find.");
    } catch (err) {
      toast.error(err instanceof ReceiptFileError ? err.message : "That photo couldn't be read.");
    } finally {
      setReading(null);
    }
  }
  function remove() {
    if (!item) return;
    startTransition(async () => {
      const res = await callAction(() => deleteCollectionItemAction({ id: item.id }));
      if (res.ok) {
        toast.success(`${item.name} deleted.`);
        router.refresh();
        onOpenChange(false);
      } else toast.error(res.error);
    });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="truncate">{item ? item.name : "Add an item"}</DialogTitle>
          <DialogDescription className="truncate">{collection.name}</DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const typed = e.currentTarget.querySelector<HTMLElement>("[data-unsaved]")?.dataset.unsaved;
            if (typed) toast.error(typed);
            else save();
          }}
        >
          {!item && canEdit && (
            <div className="grid gap-2">
              {finding ? (
                <div className="grid gap-2 rounded-md border border-hairline p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Select value={finding.source} onValueChange={(v) => openFinder(v as CardSource, { ...finding.seed, hits: null })}>
                      <SelectTrigger size="sm" className="w-56" aria-label="Catalog">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CARD_SOURCES.map((s) => (
                          <SelectItem key={s} value={s}>
                            {CARD_SOURCE_LABELS[s]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center gap-1">
                      {photo && scan.aiPhotos && (
                        <Button type="button" size="xs" variant="ghost" disabled={reading !== null} onClick={() => void askAi()}>
                          {reading === "ai" ? <Spinner /> : <Sparkles />} Ask the AI
                        </Button>
                      )}
                      <Button type="button" size="xs" variant="ghost" onClick={closeFinder}>
                        Close
                      </Button>
                    </div>
                  </div>
                  <CardSearch
                    key={finding.key}
                    source={finding.source}
                    target={{ accountId: collection.id }}
                    seed={finding.seed}
                    actionLabel="Use"
                    showPrices={currency === "USD"}
                    detailsOnly="Use without its price"
                    onPick={takePick}
                  />
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => openFinder("tcgdex")}>
                    <Search /> Find a card
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={reading !== null} onClick={() => photoPicker.current?.click()}>
                    {reading === "photo" ? (
                      <>
                        <Spinner /> Reading <span className="num">{Math.round(progress * 100)}%</span>
                      </>
                    ) : (
                      <>
                        <Camera /> From a photo
                      </>
                    )}
                  </Button>
                </div>
              )}
              {picked && (
                <p className="text-[11px] text-muted-foreground">
                  Its worth will follow the market price of the {picked.label.toLowerCase()} printing.{" "}
                  <button type="button" className="underline underline-offset-2" onClick={() => setPicked(null)}>
                    Don&apos;t link it
                  </button>
                </p>
              )}
              <input
                ref={photoPicker}
                type="file"
                accept="image/*,.heic,.heif"
                capture="environment"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void readPhoto(file);
                }}
              />
            </div>
          )}

          <fieldset disabled={!canEdit} className="grid grid-cols-2 gap-3">
            <Field label="Kind">
              <Select value={kind} onValueChange={(v) => setKind(v as CollectibleKind)} disabled={!canEdit}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COLLECTIBLE_KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {KIND_LABELS[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id="item-qty" label="Quantity">
              <Input id="item-qty" inputMode="numeric" className="num" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </Field>
            <Field id="item-name" label="Name" className="col-span-2 grid gap-1.5">
              <Input
                id="item-name"
                value={name}
                maxLength={COLLECTION_LIMITS.name}
                onChange={(e) => setName(e.target.value)}
                placeholder={kind === "card" ? "Charizard" : kind === "bullion" ? "1 oz gold bar" : kind === "coin" ? "1921 Morgan dollar" : "Name"}
                autoFocus={!item}
              />
            </Field>
            <Field id="item-set" label={kind === "coin" || kind === "bullion" ? "Series or maker" : "Set"}>
              <Input id="item-set" value={setName_} maxLength={COLLECTION_LIMITS.setName} onChange={(e) => setSetName(e.target.value)} placeholder={kind === "card" ? "Base Set" : ""} />
            </Field>
            <Field id="item-number" label={kind === "card" ? "Number" : "Number or mint mark"}>
              <Input id="item-number" value={number} maxLength={COLLECTION_LIMITS.number} onChange={(e) => setNumber(e.target.value)} placeholder={kind === "card" ? "4/102" : ""} />
            </Field>
            <Field id="item-grade" label="Condition or grade" className="col-span-2 grid gap-1.5">
              <Input
                id="item-grade"
                value={grade}
                maxLength={COLLECTION_LIMITS.grade}
                onChange={(e) => setGrade(e.target.value)}
                placeholder={kind === "card" ? "Raw NM, PSA 10…" : kind === "coin" ? "MS65, VF…" : ""}
              />
            </Field>
            <Field label="Graded by">
              <Select value={grader || "none"} onValueChange={(v) => setGrader(v === "none" ? "" : (v as Grader))} disabled={!canEdit}>
                <SelectTrigger className="w-full" aria-label="Graded by">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not graded</SelectItem>
                  {GRADERS.map((g) => (
                    <SelectItem key={g} value={g}>
                      {GRADER_LABELS[g]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id="item-cert" label="Cert number">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input id="item-cert" className="num" value={cert} maxLength={40} onChange={(e) => setCert(e.target.value)} placeholder={grader ? "On the label" : ""} />
                <Button type="button" variant="outline" size="icon" aria-label="Scan the label's barcode" title="Scan the label's barcode" disabled={reading !== null} onClick={() => labelPicker.current?.click()}>
                  {reading === "label" ? <Spinner /> : <ScanLine />}
                </Button>
              </div>
            </Field>
            {canEdit && (grader === "psa" || (grader && cert.trim())) && (
              <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                {grader === "psa" &&
                  (scan.psa ? (
                    <Button type="button" size="xs" variant="outline" disabled={pending || !cert.trim()} onClick={lookUp}>
                      {pending ? <Spinner /> : <BadgeCheck />} Fill in from PSA
                    </Button>
                  ) : (
                    <span className="text-muted-foreground">An owner or admin can add a PSA key in Settings → Household to fill these in from the cert.</span>
                  ))}
                {grader && cert.trim() && certLink(grader, cert)}
              </div>
            )}
            <Field id="item-bought" label="Bought on">
              <Input id="item-bought" type="date" className="num" max={today} value={boughtOn} onChange={(e) => setBoughtOn(e.target.value)} />
            </Field>
            <Field id="item-cost" label="Cost" hint="What you paid for all of them.">
              <Input id="item-cost" inputMode="decimal" className="num" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" />
            </Field>
            <Field id="item-other" label="Other costs" hint={costLines.length ? "The sum of its cost lines below." : "Shipping, grading, sales tax."}>
              <Input
                id="item-other"
                inputMode="decimal"
                className="num"
                value={costLines.length ? money(item!.otherCostsCents) || "0.00" : otherCosts}
                disabled={costLines.length > 0}
                onChange={(e) => setOtherCosts(e.target.value)}
                placeholder="0.00"
              />
            </Field>
            {!sold && (
              <Field
                id="item-worth"
                label="Worth today"
                hint={following ? "Follows the market price below." : item ? "Change it when the price moves; earlier days keep theirs." : "Empty = what it cost."}
              >
                <Input
                  id="item-worth"
                  inputMode="decimal"
                  className="num"
                  value={following ? money(item!.value) : worth}
                  disabled={following}
                  onChange={(e) => setWorth(e.target.value)}
                  placeholder={cost || "0.00"}
                />
              </Field>
            )}
            <Field id="item-notes" label="Notes" className="col-span-2 grid gap-1.5">
              <Textarea id="item-notes" rows={2} value={notes} maxLength={COLLECTION_LIMITS.notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </fieldset>

          <input
            ref={labelPicker}
            type="file"
            accept="image/*,.heic,.heif"
            capture="environment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void scanLabel(file);
            }}
          />

          {/* A new item's missing name needs no message: Add stays off until there is one. */}
          {problem && canEdit && (item || name.trim()) && <p className="text-xs text-destructive">{problem}</p>}

          {item && (
            <div className="grid gap-4 border-t border-hairline pt-4" onKeyDown={onEnter()}>
              <MarketSection item={item} canEdit={canEdit} currency={currency} />
              <CostLines item={item} kind="other" canEdit={canEdit} currency={currency} today={today} />
              <Photos item={item} canEdit={canEdit} />
              <LinkSection item={item} which="purchase" canEdit={canEdit} currency={currency} />
              <SaleSection item={item} canEdit={canEdit} currency={currency} today={today} onDone={() => onOpenChange(false)} />
            </div>
          )}

          {canEdit && (
            <DialogFooter className="items-center gap-2 sm:justify-between">
              {item ? (
                confirmDelete ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span>Delete it and its photos? This can&apos;t be undone.</span>
                    <Button type="button" size="xs" variant="destructive" disabled={pending} onClick={remove}>
                      Delete
                    </Button>
                    <Button type="button" size="xs" variant="ghost" onClick={() => setConfirmDelete(false)}>
                      Keep
                    </Button>
                  </div>
                ) : (
                  <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                    <Trash2 /> Delete…
                  </Button>
                )
              ) : (
                <span />
              )}
              <Button type="submit" disabled={pending || !!problem}>
                {pending && <Spinner />} {item ? "Save" : "Add"}
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
