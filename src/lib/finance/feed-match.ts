import type { FeedReport } from "@/lib/db/schema/types";
import { isGenericMerchantKey, normalizeMerchant } from "./merchant";
import { merchantKeysRelated } from "./recurring";

/**
 * Which transactions two feeds of one real account both report (plain; `finance/merge.ts` and the sync engine use it). Feeds
 * rarely agree on a name ("WM SUPERCENTER" and "Walmart"), so the amount and the date decide, and a name only speaks against
 * a match when it clearly says somebody else: two different $30 purchases a day apart must both stay when each feed missed one.
 */

export type { FeedReport };
export const MERGE_MATCH_WINDOW_DAYS = 3;

const REPORT_FIELDS = ["date", "authorizedDate", "amountCents", "currency", "description", "payee", "merchantKey", "pending"] as const satisfies readonly (keyof FeedReport)[];
export const sameReport = (a: FeedReport | null, b: FeedReport | null) => a === b || (!!a && !!b && REPORT_FIELDS.every((k) => a[k] === b[k]));

/** A feed's transaction as its report (`amountCents` in the stored sign). */
export function reportOf(t: { date: string; authorizedDate?: string | null; description: string; merchantName?: string | null; pending: boolean }, amountCents: number, currency: string): FeedReport {
  const name = normalizeMerchant(t.description, t.merchantName);
  return { date: t.date, authorizedDate: t.authorizedDate ?? null, amountCents, currency, description: t.description, payee: name.display, merchantKey: name.key, pending: t.pending };
}

/** Words for how money moved or that say nothing alone: "Payment thank you" and "Autopay" may be one payment. */
const NO_NAME = new Set(
  ("payment payments pmt pymt paymnt autopay auto pay epay epayment billpay bill thank you transfer xfer tfr online mobile web ach eft wire direct dep deposit " +
    "withdrawal debit credit card checkcard purchase recurring pos automatic internet electronic internal external from to the and of for a in at on by inc llc ltd co corp company").split(" "),
);
const naming = (key: string) => key.split(" ").filter((w) => w.length > 1 && !NO_NAME.has(w) && !/^\d+$/.test(w));

/**
 * Do two names clearly mean two different merchants? Not when either says none (a check, "payment thank you"), nor when they
 * share a word or one is in the other ("bluebottle", "blue bottle coffee").
 */
export function differentNames(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a === b || isGenericMerchantKey(a) || isGenericMerchantKey(b) || merchantKeysRelated(a, b)) return false;
  const [wa, wb] = [naming(a), naming(b)];
  if (!wa.length || !wb.length) return false;
  const [ca, cb] = [wa.join(""), wb.join("")];
  if (Math.min(ca.length, cb.length) >= 3 && (ca.includes(cb) || cb.includes(ca))) return false;
  return !wa.some((x) => wb.some((y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)))));
}

export interface MatchItem {
  amountCents: number;
  date: string;
  authorizedDate?: string | null;
  merchantKey?: string | null;
  pending?: boolean;
}
export interface MatchCandidate extends MatchItem {
  id: string;
}

export interface MatchResult {
  /** Incoming index -> candidate id. */
  matches: Map<number, string>;
  /** Matched although the names differ (the same day, or names seen together before). */
  otherName: number;
  /** Left as two transactions: the same amount within the window, but different names on different days. */
  apart: number;
}

/** A pending charge posts at most this many days after the day it was made (a hotel's hold is often settled a week later). */
export const PENDING_POSTS_WITHIN_DAYS = 10;

/** What the caller knows of the rows a feed lists, by their place in the list. */
export interface PendingHints {
  /** Rules out pairs that can't be: a row that was here before the charge. */
  could?: (goneId: string, listedIndex: number) => boolean;
  /** Rows that were here before this sync: one that comes as the charge goes is asked first. */
  before?: ReadonlySet<number>;
  /** Rows another feed has at exactly this amount: asked last, and one made on another day is a purchase of its own. */
  elsewhere?: ReadonlySet<number>;
}

/**
 * What became of pending charges one feed no longer lists (`gone`), among rows it lists now under other ids: listed index ->
 * gone id. A feed changes the id, and often the amount (a tip, a fuel pump's hold), when a charge posts. First the same amount,
 * the closest day first and never a clearly different name; then, for what is left, the same merchant whatever the amount: made on
 * the same day, more rather than less, the closest amount. Where several could be it the likeliest one is: left open, a charge
 * somebody worked on would count beside its posted row until its days were over.
 */
export function matchPending(gone: MatchCandidate[], listed: (MatchItem & { pending: boolean })[], hints: PendingHints = {}): Map<number, string> {
  const out = new Map<number, string>();
  const used = new Set<string>();
  const fits = (g: MatchCandidate, t: MatchItem, i: number) => {
    const after = Math.max(...daysOf(t)) - madeOn(g);
    return Math.sign(g.amountCents) === Math.sign(t.amountCents) && after >= -1 && after <= PENDING_POSTS_WITHIN_DAYS && (hints.could?.(g.id, i) ?? true);
  };
  /** The best pairs by these scores (compared from the first number on), each side once. */
  const take = (score: (g: MatchCandidate, t: (typeof listed)[number], i: number) => number[] | null) => {
    const pairs = listed.flatMap((t, i) =>
      out.has(i) ? [] : gone.flatMap((g) => (used.has(g.id) || !fits(g, t, i) ? [] : [{ i, g, score: score(g, t, i) }])).filter((p): p is typeof p & { score: number[] } => !!p.score),
    );
    const byScore = (x: number[], y: number[]) => x.map((v, k) => v - y[k]).find((d) => d !== 0) ?? 0;
    pairs.sort((x, y) => byScore(x.score, y.score) || x.i - y.i || (x.g.id < y.g.id ? -1 : 1));
    for (const { i, g } of pairs) {
      if (out.has(i) || used.has(g.id)) continue;
      out.set(i, g.id);
      used.add(g.id);
    }
  };
  const early = (i: number) => Number(!!hints.before?.has(i));
  take((g, t, i) => {
    if (g.amountCents !== t.amountCents || differentNames(g.merchantKey, t.merchantKey)) return null;
    const gap = Math.min(...daysOf(g).flatMap((a) => daysOf(t).map((b) => Math.abs(a - b))));
    return [Number(t.pending), gap + (madeApart(t, g) ?? gap), Number(g.merchantKey !== t.merchantKey), early(i)];
  });
  // Several of one price: the earlier charge is the earlier row.
  const priced = new Map<string, number[]>();
  for (const i of out.keys()) priced.set(`${listed[i].amountCents}|${listed[i].merchantKey}`, [...(priced.get(`${listed[i].amountCents}|${listed[i].merchantKey}`) ?? []), i]);
  for (const is of priced.values()) {
    const rows = [...is].sort((x, y) => madeOn(listed[x]) - madeOn(listed[y]) || x - y);
    const charges = is.map((i) => gone.find((g) => g.id === out.get(i))!).sort((x, y) => madeOn(x) - madeOn(y) || (x.id < y.id ? -1 : 1));
    if (rows.every((i, k) => fits(charges[k], listed[i], i))) rows.forEach((i, k) => out.set(i, charges[k].id));
  }
  take((g, t, i) => {
    if (t.pending || !t.merchantKey || t.merchantKey !== g.merchantKey || isGenericMerchantKey(t.merchantKey)) return null;
    const apart = madeApart(g, t);
    const elsewhere = !!hints.elsewhere?.has(i);
    if (elsewhere && (apart ?? 0) > 1) return null;
    const grew = Math.abs(t.amountCents) / Math.abs(g.amountCents);
    return [Number(elsewhere), apart ?? 1, early(i), Number(grew < 1), grew < 1 ? 1 / grew : grew];
  });
  return out;
}

const dayNumber = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);
const daysOf = (t: MatchItem) => (t.authorizedDate ? [dayNumber(t.date), dayNumber(t.authorizedDate)] : [dayNumber(t.date)]);
const madeOn = (t: MatchItem) => Math.min(...daysOf(t));
/** Days between two purchases, where both feeds give the day each was made. */
const madeApart = (a: MatchItem, b: MatchItem) => (a.authorizedDate && b.authorizedDate ? Math.abs(dayNumber(a.authorizedDate) - dayNumber(b.authorizedDate)) : null);
/** Two names one merchant goes by, as seen by a feed: its own name first. */
export const namePair = (incoming: string | null | undefined, candidate: string | null | undefined) => `${incoming ?? ""}|${candidate ?? ""}`;

/**
 * One-to-one matching of one feed's transactions against rows of the same real account from other
 * feeds: same signed amount, and a posted or authorized date of one within `MERGE_MATCH_WINDOW_DAYS` of a posted
 * or authorized date of the other (providers disagree on which date they report). Closest pairs
 * first (the days they were made as well, where both say it), then a same-merchant pair and one posted like it before another at
 * the same distance; every row is used once.
 * Clearly different names (`differentNames`) come after all others, and match only on the same day (made on it too), or when the two names
 * belong together: matched before (`known`, `namePair`s), matched here on another day, or left over like this at two amounts.
 */
export function matchTransactions(incoming: MatchItem[], candidates: MatchCandidate[], known: ReadonlySet<string> = new Set()): MatchResult {
  const byAmount = new Map<number, { c: MatchCandidate; days: number[] }[]>();
  for (const c of candidates) {
    const list = byAmount.get(c.amountCents) ?? [];
    list.push({ c, days: daysOf(c) });
    byAmount.set(c.amountCents, list);
  }
  type Pair = { i: number; id: string; gap: number; score: number; names: string | null };
  const pairs: Pair[] = [];
  incoming.forEach((t, i) => {
    const tDays = daysOf(t);
    for (const { c, days } of byAmount.get(t.amountCents) ?? []) {
      let gap = Infinity;
      for (const a of tDays) for (const b of days) gap = Math.min(gap, Math.abs(a - b));
      if (gap > MERGE_MATCH_WINDOW_DAYS) continue;
      const names = namePair(t.merchantKey, c.merchantKey);
      const differ = differentNames(t.merchantKey, c.merchantKey) && !known.has(names);
      const sameMerchant = !!t.merchantKey && t.merchantKey === c.merchantKey;
      const made = madeApart(t, c) ?? gap;
      pairs.push({
        i,
        id: c.id,
        gap: Math.max(gap, made),
        score: (differ ? 1000 : 0) + (gap + made) * 4 + (sameMerchant ? 0 : 2) + (!!t.pending === !!c.pending ? 0 : 1),
        names: differ ? names : null,
      });
    }
  });
  pairs.sort((a, b) => a.score - b.score || a.i - b.i || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const matches = new Map<number, string>();
  const used = new Set<string>();
  const together = new Set<string>();
  let otherName = 0;
  const isFree = (p: Pair) => !matches.has(p.i) && !used.has(p.id);
  const take = (p: Pair) => {
    if (!isFree(p)) return;
    matches.set(p.i, p.id);
    used.add(p.id);
    if (p.names) {
      otherName++;
      together.add(p.names);
    }
  };
  for (const p of pairs) if (!p.names || p.gap === 0) take(p);

  // What is left has different names on different days.
  const left = pairs.filter(isFree);
  const seen = new Map<string, { i: Set<number>; id: Set<string>; amounts: Set<number> }>();
  for (const p of left) {
    const s = seen.get(p.names!) ?? { i: new Set(), id: new Set(), amounts: new Set() };
    seen.set(p.names!, { i: s.i.add(p.i), id: s.id.add(p.id), amounts: s.amounts.add(incoming[p.i].amountCents) });
  }
  const often = (names: string) => {
    const s = seen.get(names)!;
    return s.i.size >= 2 && s.id.size >= 2 && s.amounts.size >= 2;
  };
  for (const p of left) if (together.has(p.names!) || often(p.names!)) take(p);
  return { matches, otherName, apart: new Set(left.filter(isFree).map((p) => p.i)).size };
}
