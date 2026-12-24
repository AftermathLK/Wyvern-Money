import type { RuleSplit } from "@/lib/db/schema/types";
import { allocateCents, sumCents } from "@/lib/money";

/**
 * Rules that split a charge between categories (plain module: the rule builder, the rule engine, previews and
 * retroactive runs all plan the same way). A percent split shares the charge by largest remainder, so the parts
 * add up to the cent; a fixed split takes its amounts first and gives the rest to one more category.
 */

/** Parts a rule's split may name, the rest's category included. */
export const RULE_SPLIT_MAX_PARTS = 10;

export interface PlannedPart {
  categoryId: string;
  amountCents: number;
}

export type SplitOutcome =
  | { kind: "split"; parts: PlannedPart[] }
  /**
   * One category after all: only one part came to more than 0¢ (a one-cent charge), or the fixed amounts are
   * more than the charge, when the rest's category takes all of it and `review` asks a person to look.
   */
  | { kind: "category"; categoryId: string; review: boolean };

/** What a split rule does to a charge of `amountCents` (either sign; refunds split the same way). */
export function planRuleSplit(split: RuleSplit, amountCents: number): SplitOutcome {
  if (split.mode === "percent") {
    const largest = split.parts.reduce((a, b) => (b.bps > a.bps ? b : a));
    if (amountCents === 0) return { kind: "category", categoryId: largest.categoryId, review: false };
    const amounts = allocateCents(
      amountCents,
      split.parts.map((p) => p.bps),
    );
    return settle(
      split.parts.map((p, i) => ({ categoryId: p.categoryId, amountCents: amounts[i] })),
      largest.categoryId,
    );
  }
  const abs = Math.abs(amountCents);
  const fixed = sumCents(split.parts.map((p) => p.cents));
  if (amountCents === 0 || fixed > abs) return { kind: "category", categoryId: split.restCategoryId, review: true };
  const sign = amountCents < 0 ? -1 : 1;
  return settle(
    [...split.parts.map((p) => ({ categoryId: p.categoryId, amountCents: sign * p.cents })), { categoryId: split.restCategoryId, amountCents: sign * (abs - fixed) }],
    split.restCategoryId,
  );
}

/** Parts of 0¢ dropped and parts of one category joined; fewer than two left = that one category. */
function settle(parts: PlannedPart[], fallback: string): SplitOutcome {
  const joined: PlannedPart[] = [];
  for (const p of parts) {
    if (p.amountCents === 0) continue;
    const same = joined.find((j) => j.categoryId === p.categoryId);
    if (same) same.amountCents += p.amountCents;
    else joined.push({ ...p });
  }
  if (joined.length >= 2) return { kind: "split", parts: joined };
  return { kind: "category", categoryId: joined[0]?.categoryId ?? fallback, review: false };
}

/** Every category a split names, in order (the rest's last). */
export function ruleSplitCategoryIds(split: RuleSplit): string[] {
  return [...split.parts.map((p) => p.categoryId), ...(split.mode === "fixed" ? [split.restCategoryId] : [])];
}

/** Are a transaction's parts already these (same categories and amounts, in order)? */
export function sameParts(have: PlannedPart[], want: PlannedPart[]): boolean {
  return have.length === want.length && have.every((h, i) => h.categoryId === want[i].categoryId && h.amountCents === want[i].amountCents);
}

/** A typed percentage → hundredths of a percent ("33.33" → 3333, "60%" → 6000). Null unless above 0 and below 100. */
export function parsePercentBps(text: string): number | null {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps > 0 && bps < 10_000 ? bps : null;
}

/** 6000 → "60%", 3333 → "33.33%", 1250 → "12.5%". */
export function formatBpsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}
