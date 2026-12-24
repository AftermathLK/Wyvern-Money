import { z } from "zod";

/**
 * Each person's Overview: which cards show, in what order, and which are wide (two columns of three on
 * a large screen). Plain module (browser + server). Stored in `users.overview_layout`; null = default.
 */

export const OVERVIEW_CARDS = ["netWorth", "safeToSpend", "cashFlow", "spending", "review", "bills", "watchlists"] as const;
export type OverviewCardId = (typeof OVERVIEW_CARDS)[number];

export const OVERVIEW_CARD_LABELS: Record<OverviewCardId, string> = {
  netWorth: "Net worth",
  safeToSpend: "Safe to spend",
  cashFlow: "Cash flow",
  spending: "Spending by category",
  review: "Needs review",
  bills: "Upcoming bills",
  watchlists: "Watchlists (reports with a target)",
};

export interface OverviewLayout {
  /** Every card once, in the order shown. */
  order: OverviewCardId[];
  hidden: OverviewCardId[];
  wide: OverviewCardId[];
}

export const DEFAULT_OVERVIEW_LAYOUT: OverviewLayout = {
  order: [...OVERVIEW_CARDS],
  hidden: [],
  wide: ["netWorth", "cashFlow", "review"],
};

const cardId = z.enum(OVERVIEW_CARDS);
export const overviewLayoutSchema = z.object({
  order: z.array(cardId).max(OVERVIEW_CARDS.length * 2),
  hidden: z.array(cardId).max(OVERVIEW_CARDS.length * 2),
  wide: z.array(cardId).max(OVERVIEW_CARDS.length * 2),
});

/**
 * A stored or sent layout made whole: unknown ids and repeats dropped, a card it doesn't list (one
 * added in a later version) joins at its default place, shown, at its default width.
 */
export function normalizeOverviewLayout(raw: unknown): OverviewLayout {
  const known = (v: unknown): OverviewCardId[] =>
    Array.isArray(v) ? [...new Set(v.filter((x): x is OverviewCardId => (OVERVIEW_CARDS as readonly unknown[]).includes(x)))] : [];
  if (!raw || typeof raw !== "object") return structuredClone(DEFAULT_OVERVIEW_LAYOUT);
  const r = raw as Record<string, unknown>;
  const order = known(r.order);
  const listed = new Set(order);
  for (const [i, id] of OVERVIEW_CARDS.entries()) {
    if (listed.has(id)) continue;
    // After the card that comes before it by default, else first.
    const before = OVERVIEW_CARDS.slice(0, i).findLast((b) => order.includes(b));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  }
  const wideKnown = Array.isArray(r.wide);
  const wide = new Set(known(r.wide));
  for (const id of OVERVIEW_CARDS) if (!listed.has(id) && DEFAULT_OVERVIEW_LAYOUT.wide.includes(id)) wide.add(id);
  return {
    order,
    hidden: known(r.hidden).filter((id) => listed.has(id)),
    wide: wideKnown ? order.filter((id) => wide.has(id)) : [...DEFAULT_OVERVIEW_LAYOUT.wide],
  };
}

export function isDefaultOverviewLayout(l: OverviewLayout): boolean {
  const d = DEFAULT_OVERVIEW_LAYOUT;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(l.order, d.order) && l.hidden.length === 0 && same([...l.wide].sort(), [...d.wide].sort());
}

/** One card up (-1) or down (+1); the ends stay put. */
export function moveOverviewCard(l: OverviewLayout, id: OverviewCardId, step: -1 | 1): OverviewLayout {
  const order = [...l.order];
  const at = order.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= order.length) return l;
  [order[at], order[to]] = [order[to], order[at]];
  return { ...l, order };
}

export function setOverviewCardShown(l: OverviewLayout, id: OverviewCardId, shown: boolean): OverviewLayout {
  const hidden = l.hidden.filter((x) => x !== id);
  return { ...l, hidden: shown ? hidden : [...hidden, id] };
}

export function setOverviewCardWide(l: OverviewLayout, id: OverviewCardId, wide: boolean): OverviewLayout {
  const rest = l.wide.filter((x) => x !== id);
  return { ...l, wide: wide ? l.order.filter((x) => x === id || rest.includes(x)) : rest };
}
