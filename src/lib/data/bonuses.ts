import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { listAccessibleAccounts, type AccessibleAccount, type AuthContext } from "@/lib/auth/access";
import type { ISOMonth } from "@/lib/dates";
import { db } from "@/lib/db";
import { goals, plannedBonuses } from "@/lib/db/schema";
import { bonusParts, placeKey, type PlannedBonus } from "@/lib/finance/bonuses";
import { DEBT_CLASSES, DEBT_KIND_LABELS, debtOf } from "@/lib/finance/debt";
import { effectiveTargetMonth } from "@/lib/finance/goals";
import { bonusMonths, pastBonuses, type BonusMonth } from "@/lib/finance/past-bonuses";
import { goalVisibleWhere } from "./goals";
import { loadPayStubs } from "./pay-history";

/** A person's planned bonuses are theirs alone: another member's is never read, whatever the role. */
export const ownBonuses = (auth: AuthContext) =>
  and(eq(plannedBonuses.ownerUserId, auth.user.id), eq(plannedBonuses.householdId, auth.user.householdId))!;

/** The caller's own planned bonuses, soonest first. */
export async function listBonuses(auth: AuthContext): Promise<PlannedBonus[]> {
  const rows = await db.select().from(plannedBonuses).where(ownBonuses(auth)).orderBy(asc(plannedBonuses.month), asc(plannedBonuses.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    month: r.month.slice(0, 7),
    yearly: r.yearly,
    amountCents: r.amountCents,
    parts: bonusParts(r.parts),
  }));
}

/** A place part of a bonus can go. */
export interface BonusPlace {
  kind: "plan" | "debt" | "goal";
  id: string | null;
  label: string;
  note: string | null;
  /** A goal's month: money that comes in later misses it. */
  targetMonth: ISOMonth | null;
}

/** A debt the planner can plan: terms entered, something owed, not paid in full every month. */
function isPlannable(a: AccessibleAccount, currency: string): boolean {
  if (!DEBT_CLASSES.has(a.accountClass) || a.isHidden || a.currency !== currency || a.currentBalanceCents >= 0) return false;
  const details = debtOf(a.metadata);
  return !!details && !details.paidInFull;
}

/** Where the caller's bonuses may go: the payoff plan and each debt in it, and the goals they see. */
export async function bonusPlaces(auth: AuthContext, currency: string, thisMonth: ISOMonth): Promise<BonusPlace[]> {
  const [accounts, goalRows] = await Promise.all([
    listAccessibleAccounts(auth, "all"),
    db.select().from(goals).where(goalVisibleWhere(auth)).orderBy(asc(goals.sortOrder), asc(goals.createdAt)),
  ]);
  const debts = accounts.filter((a) => isPlannable(a, currency));
  return [
    ...(debts.length ? [{ kind: "plan" as const, id: null, label: "Debt payoff plan", note: "in its order", targetMonth: null }] : []),
    ...debts.map(
      (a): BonusPlace => ({
        kind: "debt",
        id: a.id,
        label: a.customName || a.name,
        note: [DEBT_KIND_LABELS[debtOf(a.metadata)!.kind], a.mask && `···· ${a.mask}`].filter(Boolean).join(" · "),
        targetMonth: null,
      }),
    ),
    ...goalRows
      .filter((g) => !g.archivedAt)
      .map(
        (g): BonusPlace => ({
          kind: "goal",
          id: g.id,
          label: g.name,
          note: null,
          targetMonth: effectiveTargetMonth(g.targetMonth?.slice(0, 7) ?? null, g.repeatMonths, thisMonth),
        }),
      ),
  ];
}

export interface BonusesPageData {
  thisMonth: ISOMonth;
  /** Parts whose place is gone (a paid-off debt, a finished goal) are left out: not planned again. */
  bonuses: PlannedBonus[];
  places: BonusPlace[];
  /** The months bonuses came in, off the caller's own paystubs. */
  past: BonusMonth[];
}

export async function getBonusesPageData(auth: AuthContext, currency: string, thisMonth: ISOMonth): Promise<BonusesPageData> {
  const [bonuses, places, stubs] = await Promise.all([listBonuses(auth), bonusPlaces(auth, currency, thisMonth), loadPayStubs(auth)]);
  const open = new Set(places.map(placeKey));
  return {
    thisMonth,
    bonuses: bonuses.map((b) => ({ ...b, parts: b.parts.filter((p) => open.has(placeKey(p))) })),
    places,
    past: bonusMonths(pastBonuses(stubs), thisMonth),
  };
}

/** The caller's own planned bonuses for "Export my data". */
export async function bonusesForExport(auth: AuthContext) {
  return (await listBonuses(auth)).map(({ name, month, yearly, amountCents, parts }) => ({ name, month, yearly, amountCents, parts }));
}
