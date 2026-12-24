// Cron-safe (no `server-only`): the books check and Overview read these as each person.
import { and, asc, eq, or } from "drizzle-orm";
import { listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import type { ISODate, ISOMonth } from "@/lib/dates";
import type { ReportRange } from "@/lib/finance/reports";
import { db } from "@/lib/db";
import { savedReports, type OwnershipScope } from "@/lib/db/schema";
import { DEFAULT_CUSTOM, normalizeDefinition, savedReportDefinitionSchema, watchTargetSchema, type SavedReportDefinition, type WatchTarget } from "@/lib/finance/custom-report";
import { watchStatus, type WatchStatus } from "@/lib/finance/watchlists";
import { getCustomReport } from "./report-pages";

/**
 * Saved custom reports a person may open: the family ones and their own personal ones. Another member's personal
 * report is never listed or read here.
 */

export interface SavedReport {
  id: string;
  name: string;
  scope: OwnershipScope;
  definition: SavedReportDefinition;
  target: WatchTarget | null;
}

type Row = typeof savedReports.$inferSelect;

const visible = (auth: AuthContext) =>
  and(eq(savedReports.householdId, auth.user.householdId), or(eq(savedReports.scope, "family"), eq(savedReports.ownerUserId, auth.user.id)));

/**
 * Stands for the accounts of a filter the viewer can't see (one that was shared when the report was saved), however many: they
 * aren't named or counted. Still in the list, since a filter with nothing left would count every account.
 */
const UNSEEN = "unseen";

const accountIds = async (auth: AuthContext) => new Set((await listAccessibleAccounts(auth, "all", { includeArchived: true })).map((a) => a.id));

/** A stored definition as this viewer may know it (`seen`: their accounts), read defensively (a restored backup may hold an older shape). */
function view(r: Row, seen: ReadonlySet<string>): SavedReport {
  const d = savedReportDefinitionSchema.safeParse(r.definition);
  const scope = r.scope === "family" ? "family" : d.success ? d.data.scope : "all";
  const t = r.target ? watchTargetSchema.safeParse(r.target) : null;
  const definition = normalizeDefinition(d.success ? d.data : DEFAULT_CUSTOM);
  const accounts = { ...definition.accounts, values: [...new Set(definition.accounts.values.map((id) => (seen.has(id) ? id : UNSEEN)))] };
  return {
    id: r.id,
    name: r.name,
    scope: r.scope,
    definition: { ...definition, accounts, scope },
    target: t?.success ? t.data : null,
  };
}

export async function listSavedReports(auth: AuthContext): Promise<SavedReport[]> {
  const rows = await db.select().from(savedReports).where(visible(auth)).orderBy(asc(savedReports.sortOrder), asc(savedReports.name), asc(savedReports.createdAt));
  if (!rows.length) return [];
  const seen = await accountIds(auth);
  return rows.map((r) => view(r, seen));
}

export async function getSavedReport(auth: AuthContext, id: string): Promise<SavedReport | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(savedReports).where(and(visible(auth), eq(savedReports.id, id)));
  return row ? view(row, await accountIds(auth)) : null;
}

/** Most watchlists Overview works out at once. */
export const WATCHLIST_MAX = 12;

export interface Watchlist {
  id: string;
  name: string;
  scope: OwnershipScope;
  target: WatchTarget;
  status: WatchStatus;
  /** The months it covers (its own period, ending at the month shown). */
  range: ReportRange;
}

/** Each saved report with a target, run over its own accounts and period, ending at `month`. */
export async function getWatchlists(auth: AuthContext, month: ISOMonth, today: ISODate): Promise<Watchlist[]> {
  const reports = (await listSavedReports(auth)).filter((r) => r.target).slice(0, WATCHLIST_MAX);
  const out: Watchlist[] = [];
  for (const r of reports) {
    const { report, range } = await getCustomReport(auth, r.definition.scope, r.definition, { month, today });
    out.push({
      id: r.id,
      name: r.name,
      scope: r.scope,
      target: r.target!,
      status: watchStatus(r.target!, report.total, range.whole, today),
      range,
    });
  }
  return out;
}
