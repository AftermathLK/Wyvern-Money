/**
 * Collections (cards, coins, bullion, sealed product): plain rules shared by the browser and the server.
 *
 * Every figure is integer cents for the item's whole quantity. An item is worth what it cost from the day it was
 * bought until a value is typed (`values`, each from its day on), and nothing from the day it was sold. A
 * collection's balance on a day is the sum of its items on that day; its account stores a balance only on the days
 * that sum changes (the net-worth series carries the last one forward). Other costs and selling costs can be kept line
 * by line (`CostLine`): the item's figure is then the sum of its lines.
 */
import { z } from "zod";
import { addDays, diffDays, isISODate, type ISODate } from "@/lib/dates";
import { allocateCents, parseMoneyToCents, sumCents, type Cents } from "@/lib/money";

export const COLLECTIBLE_KINDS = ["card", "sealed", "coin", "bullion", "other"] as const;
export type CollectibleKind = (typeof COLLECTIBLE_KINDS)[number];
export const KIND_LABELS: Record<CollectibleKind, string> = {
  card: "Card",
  sealed: "Sealed product",
  coin: "Coin",
  bullion: "Bullion",
  other: "Other",
};

/** Who graded a slab. PSA's certs can be looked up (with the household's own key); the others only linked to. */
export const GRADERS = ["psa", "cgc", "bgs", "sgc", "pcgs", "ngc", "other"] as const;
export type Grader = (typeof GRADERS)[number];
export const GRADER_LABELS: Record<Grader, string> = {
  psa: "PSA",
  cgc: "CGC",
  bgs: "Beckett (BGS)",
  sgc: "SGC",
  pcgs: "PCGS",
  ngc: "NGC",
  other: "Another grader",
};

/** A collection is a manual other-asset account marked in its metadata; its balance is its items'. */
export function isCollectionAccount(a: { metadata?: Record<string, unknown> | null }): boolean {
  return a.metadata?.collection === true;
}

/** Limits shared by the forms and the actions. */
export const COLLECTION_LIMITS = {
  name: 120,
  setName: 120,
  number: 40,
  grade: 40,
  notes: 500,
  quantity: 100_000,
  /** $10 million for one item's cost, value or sale. */
  maxCents: 1_000_000_000,
  items: 5_000,
  values: 1_000,
  photos: 10,
  costs: 50,
  costLabel: 80,
  earliest: "1900-01-01",
} as const;

/** What the whole quantity was worth from `on` (until a later entry or the sale). */
export interface ItemValue {
  on: ISODate;
  cents: Cents;
  /** From the market: the price of one on `day` (a `collectible_prices` row) × the quantity then = cents. */
  market?: MarketPoint;
}

export interface MarketPoint {
  per: Cents;
  qty: number;
  day: ISODate;
  /** The stored price it came from (`source|card id|variant`), and a metal's fine weight of one in µoz. */
  key: string;
  fine?: number;
}

export interface ItemFacts {
  quantity: number;
  boughtOn: ISODate;
  /** Price paid for the whole quantity. */
  costCents: Cents;
  /** Shipping, grading, sales tax and the like, for the whole quantity. */
  otherCostsCents: Cents;
  values: ItemValue[];
  soldOn: ISODate | null;
  /** What the buyer paid. */
  salePriceCents: Cents | null;
  /** Platform fees, shipping and the like. */
  sellingCostsCents: Cents | null;
}

/** Typed values in day order, one per day (the last typed wins), only from the purchase day up to before the sale. */
export function normalizeValues(values: ItemValue[], boughtOn: ISODate, soldOn: ISODate | null): ItemValue[] {
  const byDay = new Map<ISODate, ItemValue>();
  for (const v of values) {
    if (v.on < boughtOn || (soldOn && v.on >= soldOn)) continue;
    byDay.set(v.on, v.market ? { on: v.on, cents: v.cents, market: { ...v.market } } : { on: v.on, cents: v.cents });
  }
  return [...byDay.values()].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
}

/** What an item was worth on `day`: 0 before it was bought and from the day it was sold. */
export function valueOn(item: ItemFacts, day: ISODate): Cents {
  if (day < item.boughtOn) return 0;
  if (item.soldOn && day >= item.soldOn) return 0;
  let cents = item.costCents;
  for (const v of item.values) {
    if (v.on > day) break;
    if (v.on >= item.boughtOn) cents = v.cents;
  }
  return cents;
}

/** A collection's balance on `day`. */
export function balanceOn(items: ItemFacts[], day: ISODate): Cents {
  return sumCents(items.map((i) => valueOn(i, day)));
}

/** Days on which an item's value can change. */
function changeDays(item: ItemFacts): ISODate[] {
  const days = [item.boughtOn, ...item.values.map((v) => v.on)];
  if (item.soldOn) days.push(item.soldOn);
  return days;
}

export interface BalanceRow {
  date: ISODate;
  cents: Cents;
}

/**
 * The balances a collection's account stores: one on `start` (0 when nothing was held yet), one on each later day the
 * sum changes, and one today. Carried forward day by day they give `balanceOn` for every day from `start` to today.
 */
export function balanceRows(items: ItemFacts[], start: ISODate, today: ISODate): BalanceRow[] {
  if (start > today) start = today;
  const days = new Set<ISODate>([start, today]);
  for (const item of items) for (const d of changeDays(item)) if (d > start && d <= today) days.add(d);
  const rows: BalanceRow[] = [];
  for (const date of [...days].sort()) {
    const cents = balanceOn(items, date);
    const last = rows[rows.length - 1];
    if (last && last.cents === cents && date !== today) continue;
    rows.push({ date, cents });
  }
  return rows;
}

/** Where a collection's stored history starts: the day before its first purchase, not before `historyStart`. */
export function historyStartFor(items: ItemFacts[], historyStart: ISODate | null, today: ISODate): ISODate {
  if (!items.length) return today;
  const first = items.reduce((min, i) => (i.boughtOn < min ? i.boughtOn : min), items[0].boughtOn);
  const before = addDays(first, -1);
  if (historyStart && historyStart > before) return historyStart < today ? historyStart : today;
  return before;
}

/** Cost with its other costs: the amount a gain is measured from. */
export const costBasis = (item: Pick<ItemFacts, "costCents" | "otherCostsCents">): Cents => item.costCents + item.otherCostsCents;

/** Proceeds − selling costs − cost with its other costs; null while unsold. */
export function saleGain(item: ItemFacts): Cents | null {
  if (!item.soldOn || item.salePriceCents === null) return null;
  return item.salePriceCents - (item.sellingCostsCents ?? 0) - costBasis(item);
}

/** One year after `day`; Feb 29 becomes Feb 28. */
export function anniversary(day: ISODate): ISODate {
  const y = Number(day.slice(0, 4)) + 1;
  const md = day.slice(5);
  if (md === "02-29") return `${y}-02-28`;
  return `${y}-${md}`;
}

/** Held more than one year: sold after the purchase's first anniversary. */
export function heldOverAYear(boughtOn: ISODate, soldOn: ISODate): boolean {
  return soldOn > anniversary(boughtOn);
}

export const heldDays = (boughtOn: ISODate, soldOn: ISODate): number => diffDays(soldOn, boughtOn);

/**
 * Selling part of an item: its cost, other costs and values are shared by quantity to the cent (largest remainder),
 * so the two parts add up to the whole. With cost lines, each line is shared the same way and the other costs are the
 * sum of each part's lines. A market value counted for this quantity stays the price of one × each part's quantity.
 */
export function splitItem<T extends ItemFacts, L extends { cents: Cents }>(
  item: T,
  part: number,
  otherLines: L[] = [],
): { part: T; rest: T; lines: { part: L[]; rest: L[] } } {
  if (!Number.isInteger(part) || part < 1 || part >= item.quantity) throw new Error("A part must be smaller than the whole.");
  const w = [part, item.quantity - part];
  const share = (cents: Cents) => allocateCents(cents, w);
  const [cost0, cost1] = share(item.costCents);
  const lines = splitLines(otherLines, part, item.quantity);
  const [other0, other1] = otherLines.length ? [sumCents(lines.part.map((l) => l.cents)), sumCents(lines.rest.map((l) => l.cents))] : share(item.otherCostsCents);
  const valueParts = (v: ItemValue): [ItemValue, ItemValue] => {
    const m = v.market;
    if (m && m.qty === item.quantity) {
      return [
        { on: v.on, cents: m.per * w[0], market: { ...m, qty: w[0] } },
        { on: v.on, cents: m.per * w[1], market: { ...m, qty: w[1] } },
      ];
    }
    const [a, b] = share(v.cents);
    return [
      { on: v.on, cents: a },
      { on: v.on, cents: b },
    ];
  };
  const vals = item.values.map(valueParts);
  return {
    part: { ...item, quantity: part, costCents: cost0, otherCostsCents: other0, values: vals.map((v) => v[0]) },
    rest: { ...item, quantity: w[1], costCents: cost1, otherCostsCents: other1, values: vals.map((v) => v[1]) },
    lines,
  };
}

// --- Cost lines ------------------------------------------------------------------------------------

export const COST_KINDS = ["other", "selling"] as const;
export type CostKind = (typeof COST_KINDS)[number];

export interface CostLine {
  kind: CostKind;
  paidOn: ISODate;
  label: string;
  cents: Cents;
  receiptId: string | null;
}

/** The item's figure for a kind of cost: the sum of its lines of that kind. */
export const sumLines = (lines: Pick<CostLine, "kind" | "cents">[], kind: CostKind): Cents => sumCents(lines.filter((l) => l.kind === kind).map((l) => l.cents));

/** Each line shared between `part` and the rest of `whole` to the cent; a share that comes to nothing is left out. */
export function splitLines<L extends { cents: Cents }>(lines: L[], part: number, whole: number): { part: L[]; rest: L[] } {
  const out = { part: [] as L[], rest: [] as L[] };
  for (const l of lines) {
    const [a, b] = allocateCents(l.cents, [part, whole - part]);
    if (a) out.part.push({ ...l, cents: a });
    if (b) out.rest.push({ ...l, cents: b });
  }
  return out;
}

export interface CollectionTotals {
  /** Items held today and their units. */
  held: number;
  units: number;
  value: Cents;
  basis: Cents;
  /** value − basis of what's held. */
  unrealized: Cents;
  sold: number;
  realized: Cents;
}

export function collectionTotals(items: ItemFacts[], today: ISODate): CollectionTotals {
  const held = items.filter((i) => i.boughtOn <= today && !(i.soldOn && i.soldOn <= today));
  const sold = items.filter((i) => i.soldOn && i.soldOn <= today);
  const value = sumCents(held.map((i) => valueOn(i, today)));
  const basis = sumCents(held.map(costBasis));
  return {
    held: held.length,
    units: held.reduce((n, i) => n + i.quantity, 0),
    value,
    basis,
    unrealized: value - basis,
    sold: sold.length,
    realized: sumCents(sold.map((i) => saleGain(i) ?? 0)),
  };
}

// --- Taxes: collectibles sold in a year -----------------------------------------------------------

export interface SaleTotals {
  count: number;
  proceeds: Cents;
  sellingCosts: Cents;
  cost: Cents;
  otherCosts: Cents;
  basis: Cents;
  gain: Cents;
}

export interface SoldRow<T> {
  item: T;
  soldOn: ISODate;
  heldDays: number;
  longTerm: boolean;
  proceeds: Cents;
  sellingCosts: Cents;
  /** What was paid for it, and its other costs (grading, shipping, tax): basis = cost + other costs. */
  cost: Cents;
  otherCosts: Cents;
  basis: Cents;
  gain: Cents;
}

const emptyTotals = (): SaleTotals => ({ count: 0, proceeds: 0, sellingCosts: 0, cost: 0, otherCosts: 0, basis: 0, gain: 0 });

function addTo(t: SaleTotals, r: SoldRow<unknown>) {
  t.count++;
  t.proceeds += r.proceeds;
  t.sellingCosts += r.sellingCosts;
  t.cost += r.cost;
  t.otherCosts += r.otherCosts;
  t.basis += r.basis;
  t.gain += r.gain;
}

/** The year's sales, held a year or less first, then over a year, each by sale date; totals for each and both. */
export function soldInYear<T extends ItemFacts>(items: T[], year: number): { rows: SoldRow<T>[]; short: SaleTotals; long: SaleTotals; all: SaleTotals } {
  const rows: SoldRow<T>[] = [];
  for (const item of items) {
    if (!item.soldOn || item.salePriceCents === null || Number(item.soldOn.slice(0, 4)) !== year) continue;
    const sellingCosts = item.sellingCostsCents ?? 0;
    const basis = costBasis(item);
    rows.push({
      item,
      soldOn: item.soldOn,
      heldDays: heldDays(item.boughtOn, item.soldOn),
      longTerm: heldOverAYear(item.boughtOn, item.soldOn),
      proceeds: item.salePriceCents,
      sellingCosts,
      cost: item.costCents,
      otherCosts: item.otherCostsCents,
      basis,
      gain: item.salePriceCents - sellingCosts - basis,
    });
  }
  rows.sort((a, b) => Number(a.longTerm) - Number(b.longTerm) || (a.soldOn < b.soldOn ? -1 : a.soldOn > b.soldOn ? 1 : 0));
  const short = emptyTotals();
  const long = emptyTotals();
  const all = emptyTotals();
  for (const r of rows) {
    addTo(r.longTerm ? long : short, r);
    addTo(all, r);
  }
  return { rows, short, long, all };
}

// --- Typed input (forms and actions) -----------------------------------------------------------------

/** Typed money: two decimals at most, not negative, within the limit. Empty = `empty`. */
export function parseItemMoney(raw: string | undefined, label: string, empty: Cents | null = 0): Cents | null {
  const s = (raw ?? "").trim();
  if (!s) return empty;
  if (/\.\d{3,}$/.test(s.replace(/[\s,]/g, ""))) throw new CollectionInputError(`${label}: two decimals at most.`);
  const cents = parseMoneyToCents(s);
  if (cents === null) throw new CollectionInputError(`${label}: enter an amount like 12.50.`);
  if (cents < 0) throw new CollectionInputError(`${label} can't be below zero.`);
  if (cents > COLLECTION_LIMITS.maxCents) throw new CollectionInputError(`${label} is over the limit.`);
  return cents;
}

export class CollectionInputError extends Error {}

/** A typed day: a real date, not in the future, not before 1900. */
export function checkDay(raw: string, label: string, today: ISODate): ISODate {
  const s = raw.trim();
  if (!isISODate(s)) throw new CollectionInputError(`${label}: choose a date.`);
  if (s > today) throw new CollectionInputError(`${label} can't be in the future.`);
  if (s < COLLECTION_LIMITS.earliest) throw new CollectionInputError(`${label} is too far back.`);
  return s;
}

const text = (max: number) => z.string().trim().max(max);

export const itemInputSchema = z.object({
  kind: z.enum(COLLECTIBLE_KINDS),
  name: text(COLLECTION_LIMITS.name).min(1, "Give it a name."),
  setName: text(COLLECTION_LIMITS.setName).default(""),
  number: text(COLLECTION_LIMITS.number).default(""),
  grade: text(COLLECTION_LIMITS.grade).default(""),
  /** Graded slabs: who graded it (empty = not graded) and the cert number on its label. */
  grader: z.enum([...GRADERS, ""]).default(""),
  cert: z.string().max(40).default(""),
  quantity: z.coerce.number().int("Quantity is a whole number.").min(1, "Quantity is at least 1.").max(COLLECTION_LIMITS.quantity),
  boughtOn: z.string().max(10),
  cost: z.string().max(32).default(""),
  otherCosts: z.string().max(32).default(""),
  /** What the whole quantity is worth today; empty keeps what's known. */
  worth: z.string().max(32).default(""),
  notes: text(COLLECTION_LIMITS.notes).default(""),
});
export type ItemInput = z.input<typeof itemInputSchema>;

/**
 * What an item's form began with, sent back with its save: a window opened before somebody sold part of it, or changed it, would
 * otherwise put the old quantity and cost back. `otherCostsCents` is null where cost lines decide them. The sale, the worth, prices and
 * photos aren't in it: the form doesn't write them.
 */
export const itemShownSchema = z.object({
  kind: z.string().max(40),
  name: z.string().max(400),
  setName: z.string().max(400).nullable(),
  number: z.string().max(400).nullable(),
  grade: z.string().max(400).nullable(),
  grader: z.string().max(40).nullable(),
  certNumber: z.string().max(40).nullable(),
  quantity: z.number().int(),
  boughtOn: z.string().max(10),
  costCents: z.number().int(),
  otherCostsCents: z.number().int().nullable(),
  notes: z.string().max(20_000).nullable(),
});
export type ItemShown = z.infer<typeof itemShownSchema>;

export function itemShown(item: Omit<ItemShown, "otherCostsCents"> & { otherCostsCents: Cents }, hasOtherLines: boolean): ItemShown {
  const { kind, name, setName, number, grade, grader, certNumber, quantity, boughtOn, costCents, notes } = item;
  return { kind, name, setName, number, grade, grader, certNumber, quantity, boughtOn, costCents, notes, otherCostsCents: hasOtherLines ? null : item.otherCostsCents };
}

/** Whether the item says something else by now than a form showed. */
export function itemChanged(shown: ItemShown, now: ItemShown): boolean {
  return (Object.keys(now) as (keyof ItemShown)[]).some((k) => shown[k] !== now[k] && !(k === "otherCostsCents" && (shown[k] === null || now[k] === null)));
}
export const ITEM_CHANGED = "This item was changed since you opened it (somebody sold part of it, or edited it). Close it, open it again and check before saving.";

export const costInputSchema = z.object({
  kind: z.enum(COST_KINDS),
  paidOn: z.string().max(10),
  label: text(COLLECTION_LIMITS.costLabel).min(1, "Say what it was for."),
  amount: z.string().max(32),
});
export type CostInput = z.input<typeof costInputSchema>;

export const saleInputSchema = z.object({
  soldOn: z.string().max(10),
  price: z.string().max(32),
  sellingCosts: z.string().max(32).default(""),
  /** How many of the item's quantity were sold (the rest stays as its own item). */
  quantity: z.coerce.number().int().min(1),
});
export type SaleInput = z.input<typeof saleInputSchema>;
