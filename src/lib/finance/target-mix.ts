/**
 * Target mix (plain: the Investments page and the server): the share of each asset class a person wants, and the
 * dollars that would bring today's holdings there. Shares are basis points of the whole (100% = 10,000), money is
 * integer cents, and every split goes through `allocateCents`, so the dollars add up to the cent: the moves of a
 * rebalance add up to zero, and new money is spent to the last cent.
 */
import { z } from "zod";
import { allocateCents, percentBps, sumCents, type Cents } from "@/lib/money";
import { ASSET_CLASSES, type AssetClass } from "./investments";

export const TARGET_TOTAL_BPS = 10_000;
/** How far a class may drift from its target before it counts as off: 5 percentage points. */
export const TARGET_BAND_DEFAULT_BPS = 500;
export const TARGET_BAND_MAX_BPS = 2_500;
/** The most new money the page plans at once ($100 million). */
export const NEW_MONEY_MAX_CENTS = 10_000_000_000;

/** Basis points per asset class; a class left out is 0%. */
export type TargetWeights = Partial<Record<AssetClass, number>>;

export interface TargetMix {
  weights: TargetWeights;
  /** A class whose share is more than this many basis points (percentage points × 100) off counts as off. */
  bandBps: number;
}

export const targetMixSchema = z.object({
  weights: z.partialRecord(z.enum(ASSET_CLASSES), z.number().int().min(0).max(TARGET_TOTAL_BPS)),
  bandBps: z.number().int().min(0).max(TARGET_BAND_MAX_BPS),
});

const sumBps = (w: TargetWeights) => ASSET_CLASSES.reduce((s, c) => s + (w[c] ?? 0), 0);

/** A stored target as it can be used: unknown classes and zero shares dropped, the band within its limits. */
export function readTargetMix(raw: { weights: unknown; bandBps: unknown }): TargetMix {
  const weights: TargetWeights = {};
  const w = raw.weights && typeof raw.weights === "object" ? (raw.weights as Record<string, unknown>) : {};
  for (const c of ASSET_CLASSES) {
    const v = w[c];
    if (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= TARGET_TOTAL_BPS) weights[c] = v;
  }
  const band = typeof raw.bandBps === "number" && Number.isInteger(raw.bandBps) ? raw.bandBps : TARGET_BAND_DEFAULT_BPS;
  return { weights, bandBps: Math.min(TARGET_BAND_MAX_BPS, Math.max(0, band)) };
}

/** Only the classes with a share, in the fixed order. */
export function compactWeights(w: TargetWeights): TargetWeights {
  const out: TargetWeights = {};
  for (const c of ASSET_CLASSES) if ((w[c] ?? 0) > 0) out[c] = w[c];
  return out;
}

/** Why a target can't be saved, in words; null when it can. */
export function targetProblem(mix: TargetMix): string | null {
  const total = sumBps(mix.weights);
  if (total === TARGET_TOTAL_BPS) return null;
  if (total === 0) return "Give at least one class a share.";
  const diff = Math.abs(TARGET_TOTAL_BPS - total);
  return total < TARGET_TOTAL_BPS
    ? `The shares add up to ${formatShare(total)}%: ${formatShare(diff)} to go.`
    : `The shares add up to ${formatShare(total)}%: ${formatShare(diff)} too many.`;
}

/** 1250 → "12.5", 3333 → "33.33", 10000 → "100". */
export function formatShare(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = Math.abs(bps % 100);
  return frac ? `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}` : String(whole);
}

/** How far off, in percentage points to one decimal as the shares are shown (half away from zero): 1066 → "10.7". */
export function formatPoints(bps: number): string {
  const tenths = Math.round(Math.abs(bps) / 10);
  return `${Math.trunc(tenths / 10)}.${tenths % 10}`;
}

/** A typed share ("33.33", "12.5%", "") in basis points: 0 to 100 with at most two decimals; null when it doesn't read. */
export function parseShare(text: string): number | null {
  const t = text.trim().replace(/%$/, "").trim();
  if (!t) return 0;
  const m = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(t) ?? /^()\.(\d{1,2})$/.exec(t);
  if (!m) return null;
  const bps = Number(m[1] || "0") * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps <= TARGET_TOTAL_BPS ? bps : null;
}

export interface ClassValue {
  label: string;
  valueCents: Cents;
}

/** Today's mix in whole percents adding up to 100 (largest remainder over the classes worth more than zero). */
export function mixFromCurrent(slices: ClassValue[]): TargetWeights {
  const held = ASSET_CLASSES.map((c) => ({ c, v: sumCents(slices.filter((s) => s.label === c).map((s) => s.valueCents)) })).filter((x) => x.v > 0);
  if (!held.length) return {};
  const percents = allocateCents(100, held.map((x) => x.v));
  const out: TargetWeights = {};
  held.forEach((x, i) => {
    if (percents[i] > 0) out[x.c] = percents[i] * 100;
  });
  return out;
}

export interface MixRow {
  label: AssetClass;
  /** What the class holds now. */
  valueCents: Cents;
  /** Its share of today's total. */
  nowBps: number;
  targetBps: number;
  /** nowBps − targetBps: above target when positive. */
  driftBps: number;
  /** More than the band away from its target. */
  off: boolean;
  /** Its target in dollars, of today's total plus any new money. */
  targetCents: Cents;
  /** Buy (positive) or sell (negative) to land exactly on the target. */
  moveCents: Cents;
  /** Only new money: what goes into this class (never negative). */
  addCents: Cents;
  /** Its share once the new money is in. */
  afterBps: number;
}

export interface MixPlan {
  /** Today's total over the classes. */
  totalCents: Cents;
  newMoneyCents: Cents;
  rows: MixRow[];
  /** Classes more than the band away. */
  offCount: number;
  /** The furthest any class is from its target, now and once the new money is in (basis points). */
  maxDriftBps: number;
  maxDriftAfterBps: number;
  buyCents: Cents;
  sellCents: Cents;
  /**
   * The new money that would bring every class to its target by buying alone, rounded up to the dollar; 0 when every
   * class is there already, null when it can't be done (a class with no target holds money, or nothing is held).
   */
  toReachCents: Cents | null;
}

const share = (part: Cents, whole: Cents) => (whole > 0 ? percentBps(part, whole) : 0);

/**
 * The plan for a target over today's classes. Rows: every class that holds money or has a target, in the fixed order.
 * `moveCents` lands each class exactly on its target of today's total plus the new money (they add up to the new money,
 * so to zero without it); `addCents` spends only the new money, on the classes below target, in proportion to how far
 * below each is. Null when the total (with the new money) isn't above zero.
 */
export function planMix(slices: ClassValue[], mix: TargetMix, newMoneyCents: Cents = 0): MixPlan | null {
  if (!Number.isSafeInteger(newMoneyCents) || newMoneyCents < 0) throw new Error("New money must be zero or more cents.");
  const values = new Map<AssetClass, Cents>();
  for (const s of slices) {
    if (!(ASSET_CLASSES as readonly string[]).includes(s.label)) continue;
    const c = s.label as AssetClass;
    values.set(c, (values.get(c) ?? 0) + s.valueCents);
  }
  const classes = ASSET_CLASSES.filter((c) => (values.get(c) ?? 0) !== 0 || (mix.weights[c] ?? 0) > 0);
  const totalCents = sumCents(classes.map((c) => values.get(c) ?? 0));
  const after = totalCents + newMoneyCents;
  if (after <= 0 || sumBps(mix.weights) !== TARGET_TOTAL_BPS) return null;

  const targets = allocateCents(after, classes.map((c) => mix.weights[c] ?? 0));
  const value = (i: number) => values.get(classes[i]) ?? 0;
  const deficits = classes.map((_, i) => Math.max(0, targets[i] - value(i)));
  const adds = newMoneyCents > 0 ? allocateCents(newMoneyCents, deficits) : classes.map(() => 0);

  const rows: MixRow[] = classes.map((label, i) => {
    const valueCents = value(i);
    const nowBps = share(valueCents, totalCents);
    const targetBps = mix.weights[label] ?? 0;
    return {
      label,
      valueCents,
      nowBps,
      targetBps,
      driftBps: nowBps - targetBps,
      off: Math.abs(nowBps - targetBps) > mix.bandBps,
      targetCents: targets[i],
      moveCents: targets[i] - valueCents,
      addCents: adds[i],
      afterBps: share(valueCents + adds[i], after),
    };
  });

  // Buying alone reaches every target once the total is at least value ÷ share for each class.
  let need = 0n;
  let reachable = totalCents > 0;
  for (const r of rows) {
    if (r.valueCents <= 0) continue;
    if (r.targetBps === 0) reachable = false;
    else {
      const t = (BigInt(r.valueCents) * BigInt(TARGET_TOTAL_BPS) + BigInt(r.targetBps) - 1n) / BigInt(r.targetBps);
      if (t > need) need = t;
    }
  }
  const short = need - BigInt(totalCents);
  // The targets are whole cents, so they can be met with less than the exact shares ask for: with nothing at all, when no
  // class is below or above its own by a cent already.
  const reached = (money: Cents) => allocateCents(totalCents + money, classes.map((c) => mix.weights[c] ?? 0)).every((t, i) => t >= value(i));
  let toReachCents: Cents | null = null;
  if (reachable) {
    toReachCents = short <= 0n || reached(0) ? 0 : Number(((short + 99n) / 100n) * 100n);
    while (toReachCents >= 200 && reached(toReachCents - 100)) toReachCents -= 100;
  }

  return {
    totalCents,
    newMoneyCents,
    rows,
    offCount: rows.filter((r) => r.off).length,
    maxDriftBps: Math.max(0, ...rows.map((r) => Math.abs(r.driftBps))),
    maxDriftAfterBps: Math.max(0, ...rows.map((r) => Math.abs(r.afterBps - r.targetBps))),
    buyCents: sumCents(rows.map((r) => Math.max(0, r.moveCents))),
    sellCents: sumCents(rows.map((r) => Math.max(0, -r.moveCents))),
    toReachCents,
  };
}
