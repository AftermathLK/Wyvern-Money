"use server";

import { and, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, getScope, requireSession, type AuthContext } from "@/lib/auth/dal";
import { getCustomChoices } from "@/lib/data/report-pages";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { savedReports } from "@/lib/db/schema";
import {
  customDefinitionSchema,
  FILTER_DIMENSIONS,
  normalizeDefinition,
  watchTargetSchema,
  type CustomDefinition,
  type SavedReportDefinition,
} from "@/lib/finance/custom-report";
import type { Scope } from "@/lib/scope";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/**
 * Saved custom reports and watchlists. Family reports belong to the household: any member may change or delete
 * them, and they read only shared accounts and family categories. Personal ones only their owner; another
 * member's is "Unknown report.", never confirmed to exist.
 */

const NAME_MAX = 80;
/** Per person for personal reports, per household for family ones. */
const REPORTS_MAX = 50;

function done() {
  revalidatePath("/reports/custom");
  revalidatePath("/overview");
}

type Row = typeof savedReports.$inferSelect;

async function editableReport(auth: AuthContext, id: string): Promise<Row> {
  const [r] = await db
    .select()
    .from(savedReports)
    .where(and(eq(savedReports.id, z.uuid().parse(id)), eq(savedReports.householdId, auth.user.householdId)));
  if (!r || (r.scope === "personal" && r.ownerUserId !== auth.user.id)) throw new AuthorizationError("Unknown report.");
  return r;
}

const saveSchema = z.object({
  id: z.uuid().nullish(),
  name: z.string().max(500),
  /** Only read when creating: a report keeps the scope it was made with. */
  scope: z.enum(["family", "personal"]),
  definition: customDefinitionSchema,
  target: watchTargetSchema.nullable(),
});
export type SaveReportInput = z.input<typeof saveSchema>;

/**
 * Every value the filters name must be one the report may read: a family report only shared accounts, family
 * categories and the merchants and tags of shared accounts, so nothing personal is ever written into it.
 */
async function checkDefinition(auth: AuthContext, d: CustomDefinition, runScope: Scope, today: string): Promise<CustomDefinition> {
  const def = normalizeDefinition(d);
  const choices = await getCustomChoices(auth, runScope === "family" ? "family" : "all", today);
  for (const k of FILTER_DIMENSIONS) {
    const allowed = new Set(choices[k].map((c) => c.value));
    if (def[k].values.some((v) => !allowed.has(v))) {
      throw new UserFacingError(
        runScope === "family"
          ? "A family report can only filter on shared accounts, family categories, and the merchants and tags of shared accounts. Remove the others and save again."
          : "Some filters name something this report can't read any more. Remove them and save again.",
      );
    }
  }
  return def;
}

/** Save a report: a new one (no `id`), or changes to one this person may edit. A target makes it a watchlist. */
export async function saveReportAction(input: SaveReportInput, saveId?: string) {
  return runSave(input?.id ? undefined : saveId, input, async () => {
    const auth = await requireSession();
    const d = saveSchema.parse(input);
    const name = d.name.replace(/\s+/g, " ").trim();
    if (!name) throw new UserFacingError("Give the report a name.");
    if (name.length > NAME_MAX) throw new UserFacingError(`Keep the name under ${NAME_MAX} characters.`);
    const household = await getHousehold(auth.user.householdId);
    const today = todayISO(household.timezone);
    const existing = d.id ? await editableReport(auth, d.id) : null;
    const scope = existing?.scope ?? d.scope;
    // Which accounts it reads: shared ones for a family report; for a personal one, the scope it was first saved in.
    const runScope: Scope =
      scope === "family" ? "family" : ((existing?.definition as SavedReportDefinition | undefined)?.scope ?? (await getScope()));
    const definition: SavedReportDefinition = { ...(await checkDefinition(auth, d.definition, runScope, today)), scope: runScope };

    if (existing) {
      await db
        .update(savedReports)
        .set({ name, definition, target: d.target, updatedAt: new Date() })
        .where(eq(savedReports.id, existing.id));
      done();
      return { id: existing.id };
    }
    const mine =
      scope === "family"
        ? and(eq(savedReports.householdId, auth.user.householdId), eq(savedReports.scope, "family"))
        : and(eq(savedReports.householdId, auth.user.householdId), eq(savedReports.ownerUserId, auth.user.id));
    const [{ n }] = await db.select({ n: count() }).from(savedReports).where(mine);
    if (n >= REPORTS_MAX) throw new UserFacingError(`That's ${REPORTS_MAX} saved reports already: delete one first.`);
    const [row] = await db
      .insert(savedReports)
      .values({
        householdId: auth.user.householdId,
        scope,
        ownerUserId: scope === "personal" ? auth.user.id : null,
        createdByUserId: auth.user.id,
        name,
        definition,
        target: d.target,
      })
      .returning({ id: savedReports.id });
    done();
    return { id: row.id };
  });
}

export async function deleteReportAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const r = await editableReport(auth, input.id);
    await db.delete(savedReports).where(eq(savedReports.id, r.id));
    done();
    return null;
  });
}
