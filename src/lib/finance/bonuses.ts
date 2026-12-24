/**
 * Bonuses in Planning (plain module: browser + server): the one-time money a person expects and where
 * each part of it should go. Only what they typed counts; nothing is guessed (what past bonuses came
 * to, off their paystubs, is in `past-bonuses.ts`). Integer cents.
 */
import { z } from "zod";
import type { PlannedBonusPart } from "@/lib/db/schema";
import { addMonths, type ISOMonth } from "@/lib/dates";
import { sumCents, type Cents } from "@/lib/money";
import type { PlanLump } from "./debt";
import { effectiveTargetMonth } from "./goals";

export type BonusPart = PlannedBonusPart;

export const BONUS_NAME_MAX = 80;
/** $10 million. */
export const BONUS_AMOUNT_MAX = 1_000_000_000;
export const BONUS_PARTS_MAX = 20;
/** Bonuses a person can plan at once. */
export const BONUSES_MAX = 50;
/** How far ahead one can be planned. */
export const BONUS_MAX_YEARS = 10;

export const bonusPartSchema = z
  .object({
    kind: z.enum(["plan", "debt", "goal"]),
    id: z.uuid().nullable(),
    cents: z.number().int().min(1).max(BONUS_AMOUNT_MAX),
  })
  .refine((p) => (p.kind === "plan") === (p.id === null), "Pick where it goes");

/** The parts stored on a row; any that don't read are dropped. */
export function bonusParts(raw: unknown): BonusPart[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p) => {
    const parsed = bonusPartSchema.safeParse(p);
    return parsed.success ? [parsed.data] : [];
  });
}

/** A place part of a bonus goes, as one string (a select's value, a map's key). */
export const placeKey = (p: Pick<BonusPart, "kind" | "id">) => (p.id ? `${p.kind}:${p.id}` : p.kind);

/** Parts going to the same place, added up in the order they were first given. */
export function mergeParts(parts: readonly BonusPart[]): BonusPart[] {
  const out = new Map<string, BonusPart>();
  for (const p of parts) out.set(placeKey(p), { ...p, cents: (out.get(placeKey(p))?.cents ?? 0) + p.cents });
  return [...out.values()];
}

export interface PlannedBonus {
  id: string;
  name: string;
  /** The month it was planned for; a yearly one comes back in it every year. */
  month: ISOMonth;
  yearly: boolean;
  amountCents: Cents;
  parts: BonusPart[];
}

/** The next month it's expected (this one included); null once a one-time one's month has passed. */
export function nextBonusMonth(b: Pick<PlannedBonus, "month" | "yearly">, thisMonth: ISOMonth): ISOMonth | null {
  if (b.month >= thisMonth) return b.month;
  return b.yearly ? effectiveTargetMonth(b.month, 12, thisMonth) : null;
}

/** Every month it's expected from this one through `through`. */
export function bonusMonthsAhead(b: Pick<PlannedBonus, "month" | "yearly">, thisMonth: ISOMonth, through: ISOMonth): ISOMonth[] {
  const out: ISOMonth[] = [];
  for (let m = nextBonusMonth(b, thisMonth); m && m <= through; m = b.yearly ? addMonths(m, 12) : null) out.push(m);
  return out;
}

const YEARS_AHEAD = 100;
const farthest = (thisMonth: ISOMonth) => addMonths(thisMonth, YEARS_AHEAD * 12);

/** The payments planned bonuses make toward debts: through the plan's order, or straight to one debt. */
export function debtLumps(bonuses: readonly PlannedBonus[], thisMonth: ISOMonth): PlanLump[] {
  return bonuses.flatMap((b) => {
    const parts = b.parts.filter((p) => p.kind !== "goal");
    if (!parts.length) return [];
    return bonusMonthsAhead(b, thisMonth, farthest(thisMonth)).flatMap((month) => parts.map((p) => ({ month, cents: p.cents, debtId: p.id })));
  });
}

/** Money on its way to a goal. */
export interface GoalLump {
  month: ISOMonth;
  cents: Cents;
}

/** What planned bonuses put toward a goal, month by month. */
export function goalLumps(bonuses: readonly PlannedBonus[], goalId: string, thisMonth: ISOMonth): GoalLump[] {
  return bonuses
    .flatMap((b) => {
      const cents = sumCents(b.parts.filter((p) => p.kind === "goal" && p.id === goalId).map((p) => p.cents));
      return cents > 0 ? bonusMonthsAhead(b, thisMonth, farthest(thisMonth)).map((month) => ({ month, cents })) : [];
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

export interface BonusTotals {
  /** Expected over the next 12 months, this one included. */
  cents: Cents;
  count: number;
  debtCents: Cents;
  goalCents: Cents;
  /** Not put anywhere yet. */
  openCents: Cents;
}

/** What's ahead over the next 12 months, and where it goes. */
export function bonusTotals(bonuses: readonly PlannedBonus[], thisMonth: ISOMonth): BonusTotals {
  const ahead = bonuses.filter((b) => bonusMonthsAhead(b, thisMonth, addMonths(thisMonth, 11)).length > 0);
  const parts = ahead.flatMap((b) => b.parts);
  const cents = sumCents(ahead.map((b) => b.amountCents));
  const goalCents = sumCents(parts.filter((p) => p.kind === "goal").map((p) => p.cents));
  const debtCents = sumCents(parts.filter((p) => p.kind !== "goal").map((p) => p.cents));
  return { cents, count: ahead.length, debtCents, goalCents, openCents: Math.max(0, cents - debtCents - goalCents) };
}
