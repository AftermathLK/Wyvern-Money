// Cron-safe (no `server-only`): the books check (`src/lib/books/check.ts`) reads these as each person.
import { and, eq, isNull, or } from "drizzle-orm";
import type { AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { investmentTargets } from "@/lib/db/schema";
import { readTargetMix, type TargetMix } from "@/lib/finance/target-mix";
import type { Scope } from "@/lib/scope";

/**
 * The family's target (every member may read and change it) or a person's own (only them, whatever their role:
 * another member's is never read here). The Family scope uses the family's; All and Personal the person's own.
 */
export type TargetKind = "family" | "personal";

export const targetKindFor = (scope: Scope): TargetKind => (scope === "family" ? "family" : "personal");

/** The one row of that kind the caller may read. */
export function targetRowOf(auth: AuthContext, kind: TargetKind) {
  return kind === "family"
    ? and(eq(investmentTargets.householdId, auth.user.householdId), eq(investmentTargets.scope, "family"), isNull(investmentTargets.ownerUserId))
    : and(
        eq(investmentTargets.householdId, auth.user.householdId),
        eq(investmentTargets.scope, "personal"),
        eq(investmentTargets.ownerUserId, auth.user.id),
      );
}

export interface TargetMixView {
  kind: TargetKind;
  mix: TargetMix | null;
  updatedAt: string | null;
}

/** The target the page uses for this scope; `mix` null when none is set. */
export async function getTargetMix(auth: AuthContext, scope: Scope): Promise<TargetMixView> {
  const kind = targetKindFor(scope);
  const [row] = await db
    .select({ weights: investmentTargets.weights, bandBps: investmentTargets.bandBps, updatedAt: investmentTargets.updatedAt })
    .from(investmentTargets)
    .where(targetRowOf(auth, kind))
    .limit(1);
  return { kind, mix: row ? readTargetMix(row) : null, updatedAt: row?.updatedAt.toISOString() ?? null };
}

/** "Export my data": the family's target and the caller's own. */
export async function targetMixesForExport(auth: AuthContext) {
  const rows = await db
    .select({ scope: investmentTargets.scope, weights: investmentTargets.weights, bandBps: investmentTargets.bandBps, updatedAt: investmentTargets.updatedAt })
    .from(investmentTargets)
    .where(or(targetRowOf(auth, "family"), targetRowOf(auth, "personal")));
  return rows
    .map((r) => ({ scope: r.scope, ...readTargetMix(r), updatedAt: r.updatedAt.toISOString() }))
    .sort((a, b) => a.scope.localeCompare(b.scope));
}
