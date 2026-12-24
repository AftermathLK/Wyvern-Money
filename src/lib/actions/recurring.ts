"use server";

import { and, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { recurringCategoryProblem, recurringScope } from "@/lib/finance/visibility-rules";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  getHousehold,
  requireAccountAccess,
  requireSession,
  type AccessibleAccount,
  type AuthContext,
} from "@/lib/auth/dal";
import { HISTORY_MONTHS, canEditSeries, detectSuggestions } from "@/lib/data/recurring";
import { AUDIT_HISTORY_DAYS, getSubscriptionAudit } from "@/lib/data/subscriptions";
import { isISODate, todayISO } from "@/lib/dates";
import { db, type DbOrTx } from "@/lib/db";
import { categories, recurringSeries } from "@/lib/db/schema";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { editedSchedule, nextOccurrence } from "@/lib/finance/recurring";
import { parseMoneyToCents } from "@/lib/money";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

const FREQUENCIES = ["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "semiannual", "annual"] as const;
const dateSchema = z.string().refine(isISODate, "Invalid date");

const seriesSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  payee: z.string().trim().max(120).optional().nullable(),
  amount: z.string().trim().min(1, "Amount is required").max(20),
  direction: z.enum(["bill", "income"]),
  frequency: z.enum(FREQUENCIES),
  nextDueDate: dateSchema,
  accountId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  scope: z.enum(["family", "personal"]),
  isSubscription: z.boolean(),
  notes: z.string().trim().max(500).optional().nullable(),
  amountToleranceBps: z.number().int().min(0).max(5000).optional(),
});

function done() {
  // Bills & income, Subscriptions and Forecast all read the series.
  revalidatePath("/recurring", "layout");
  revalidatePath("/overview");
}

/** A category of the caller's (family or their own) whose name says subscription. */
async function isSubscriptionCategory(auth: AuthContext, categoryId: string | null): Promise<boolean> {
  if (!categoryId) return false;
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.id, categoryId),
        eq(categories.householdId, auth.user.householdId),
        or(eq(categories.scope, "family"), eq(categories.ownerUserId, auth.user.id)),
        ilike(categories.name, "%subscri%"),
      ),
    )
    .limit(1);
  return !!row;
}

async function assertAssignableCategory(auth: AuthContext, categoryId: string | null, scope: "family" | "personal") {
  if (!categoryId) return;
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  if (!cat) throw new AuthorizationError("Unknown category.");
  // Another member's personal category is unknown; a family item (everyone sees it) takes family categories only.
  const problem = recurringCategoryProblem(scope, cat, auth.user.id);
  if (problem === "Unknown category.") throw new AuthorizationError(problem);
  if (problem) throw new UserFacingError(problem);
}

/** A detected pattern's category, when the tracked item may carry it (a family item: family categories only). */
async function trackableCategory(auth: AuthContext, categoryId: string | null, scope: "family" | "personal") {
  if (!categoryId) return null;
  const cat = await db.query.categories.findFirst({
    where: and(eq(categories.id, categoryId), eq(categories.householdId, auth.user.householdId)),
  });
  if (!cat) return null;
  if (cat.scope === "family") return cat.id;
  return scope === "personal" && cat.ownerUserId === auth.user.id ? cat.id : null;
}

/**
 * Validate + normalize the shared fields of create/update. An update keeps the item's scope (`fixedScope`):
 * a family item stays visible to everyone, so it can't take a personal account or category.
 */
async function resolveFields(auth: AuthContext, d: z.infer<typeof seriesSchema>, fixedScope?: "family" | "personal") {
  const cents = parseMoneyToCents(d.amount);
  if (cents === null || cents === 0) throw new UserFacingError("Enter an amount like 15.99.");
  const amountCents = d.direction === "bill" ? -Math.abs(cents) : Math.abs(cents);
  let scope = fixedScope ?? d.scope;
  if (d.accountId) {
    const { account } = await requireAccountAccess(auth, d.accountId, "editor");
    const decided = recurringScope(d.scope, fixedScope, account.visibility);
    if ("error" in decided) throw new UserFacingError(decided.error);
    scope = decided.scope;
  }
  await assertAssignableCategory(auth, d.categoryId, scope);
  const payee = d.payee?.trim() || null;
  return {
    name: d.name,
    payee,
    merchantKey: normalizeMerchant(payee ?? d.name).key || null,
    amountCents,
    amountToleranceBps: d.amountToleranceBps ?? 1000,
    frequency: d.frequency,
    anchorDate: d.nextDueDate,
    nextDueDate: d.nextDueDate,
    accountId: d.accountId,
    categoryId: d.categoryId,
    scope,
    ownerUserId: auth.user.id,
    isSubscription: d.isSubscription,
    notes: d.notes?.trim() || null,
  };
}

async function requireEditableSeries(auth: AuthContext, id: string) {
  const s = await db.query.recurringSeries.findFirst({
    where: and(eq(recurringSeries.id, id), eq(recurringSeries.householdId, auth.user.householdId)),
  });
  if (!s || s.dismissedAt) throw new AuthorizationError();
  let account: AccessibleAccount | undefined;
  if (s.accountId) {
    const access = await requireAccountAccess(auth, s.accountId, "viewer");
    account = { ...access.account, accessLevel: access.accessLevel, foreign: access.foreign };
  }
  if (!canEditSeries(auth, s, account)) throw new AuthorizationError("You can't edit this recurring item.");
  return s;
}

export async function createRecurringAction(input: z.input<typeof seriesSchema>, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const fields = await resolveFields(auth, seriesSchema.parse(input));
    const [row] = await db
      .insert(recurringSeries)
      .values({ householdId: auth.user.householdId, ...fields, isAutoDetected: false })
      .returning({ id: recurringSeries.id });
    done();
    return { id: row.id };
  });
}

/** `dueKept`: the due date is the one the form showed, so the item keeps its schedule (see editedSchedule). */
export async function updateRecurringAction(input: z.input<typeof seriesSchema> & { id: string; dueKept?: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const id = z.uuid().parse(input.id);
    const dueKept = z.boolean().optional().parse(input.dueKept) ?? false;
    const existing = await requireEditableSeries(auth, id);
    const fields = await resolveFields(auth, seriesSchema.parse(input), existing.scope);
    // Whether past payments still match: without a payee, they're found by the name.
    const paymentsKept =
      (["amountCents", "amountToleranceBps", "accountId", "payee"] as const).every((k) => fields[k] === existing[k]) &&
      (fields.payee !== null || fields.merchantKey === existing.merchantKey);
    await db
      .update(recurringSeries)
      .set({
        ...fields,
        ...editedSchedule(existing, { frequency: fields.frequency, dueDate: fields.nextDueDate, dueKept, paymentsKept }),
        // Keep the original owner; a family item edited by someone else stays theirs.
        ownerUserId: existing.ownerUserId ?? fields.ownerUserId,
        updatedAt: new Date(),
      })
      .where(eq(recurringSeries.id, id));
    done();
    return null;
  });
}

export async function setRecurringActiveAction(input: { id: string; isActive: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: z.uuid(), isActive: z.boolean() }).parse(input);
    await requireEditableSeries(auth, d.id);
    await db.update(recurringSeries).set({ isActive: d.isActive, updatedAt: new Date() }).where(eq(recurringSeries.id, d.id));
    done();
    return null;
  });
}

export async function deleteRecurringAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: z.uuid() }).parse(input);
    await requireEditableSeries(auth, d.id);
    await db.delete(recurringSeries).where(eq(recurringSeries.id, d.id));
    done();
    return null;
  });
}

const suggestionSchema = z.object({
  accountId: z.uuid(),
  merchantKey: z.string().min(1).max(200),
  /** Which pattern of that merchant: its bill or its deposit (older clients: whichever is found). */
  direction: z.enum(["in", "out"]).optional(),
});

/** Re-run detection server-side for one account so nothing about the pattern is client-supplied. */
/** History windows to detect over: Bills & income's 13 months first, or the audit's two years first. */
const RECURRING_WINDOWS = [HISTORY_MONTHS * 31, AUDIT_HISTORY_DAYS];
const AUDIT_WINDOWS = [AUDIT_HISTORY_DAYS, HISTORY_MONTHS * 31];

async function findSuggestion(auth: AuthContext, accountId: string, merchantKey: string, direction?: "in" | "out", windows = RECURRING_WINDOWS) {
  // Tracking or dismissing a pattern changes what everyone who sees the account is shown: an editor's call.
  const access = await requireAccountAccess(auth, accountId, "editor");
  const account: AccessibleAccount = { ...access.account, accessLevel: access.accessLevel, foreign: access.foreign };
  const household = await getHousehold(auth.user.householdId);
  const today = todayISO(household.timezone);
  // The page that showed it detected over one of these (a yearly charge needs the longer one).
  for (const days of windows) {
    const found = (await detectSuggestions(auth, [account], today, undefined, days)).find(
      (p) => p.merchantKey === merchantKey && (!direction || (direction === "in") === p.amountCents > 0),
    );
    if (found) return { found, account, today };
  }
  throw new UserFacingError("That pattern is no longer detected.");
}

interface TrackOptions {
  subscription?: boolean;
  reviewed?: boolean;
  windows?: number[];
}

/**
 * Track a detected pattern; a bill is a subscription when it looks like one or its category says so. Two people (or a double press)
 * at the same moment track it once: the second finds what the first added while it was looking.
 */
async function trackFound(auth: AuthContext, accountId: string, merchantKey: string, direction: "in" | "out" | undefined, opts: TrackOptions = {}) {
  const tracked = (from: DbOrTx) =>
    from
      .select({ id: recurringSeries.id, amountCents: recurringSeries.amountCents })
      .from(recurringSeries)
      .where(
        and(
          eq(recurringSeries.householdId, auth.user.householdId),
          eq(recurringSeries.accountId, accountId),
          eq(recurringSeries.merchantKey, merchantKey),
          isNull(recurringSeries.dismissedAt),
        ),
      );
  const before = new Set((await tracked(db)).map((s) => s.id));
  const { found, account, today } = await findSuggestion(auth, accountId, merchantKey, direction, opts.windows);
  const isSubscription =
    found.amountCents < 0 && (opts.subscription || found.isSubscription || (await isSubscriptionCategory(auth, found.categoryId)));
  const scope = account.visibility === "shared" ? "family" : "personal";
  const categoryId = await trackableCategory(auth, found.categoryId, scope);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`track:${account.id}:${merchantKey}`}, 0))`);
    const added = (await tracked(tx)).find((s) => !before.has(s.id) && s.amountCents > 0 === found.amountCents > 0);
    if (added) {
      if (opts.reviewed || isSubscription) {
        await tx
          .update(recurringSeries)
          .set({ ...(isSubscription ? { isSubscription } : {}), ...(opts.reviewed ? { reviewedAt: new Date() } : {}) })
          .where(eq(recurringSeries.id, added.id));
      }
      return;
    }
    await tx.insert(recurringSeries).values({
      householdId: auth.user.householdId,
      accountId: account.id,
      scope,
      ownerUserId: auth.user.id,
      name: found.payee,
      payee: found.payee,
      merchantKey: found.merchantKey,
      categoryId,
      amountCents: found.amountCents,
      amountToleranceBps: found.amountToleranceBps,
      frequency: found.frequency,
      anchorDate: found.anchorDate,
      nextDueDate: found.nextDueDate >= today ? found.nextDueDate : nextOccurrence(found.frequency, found.anchorDate, today),
      lastSeenDate: found.lastDate,
      isAutoDetected: true,
      isSubscription,
      reviewedAt: opts.reviewed ? new Date() : null,
    });
  });
  done();
  return { name: found.payee };
}

export async function acceptSuggestionAction(input: z.input<typeof suggestionSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = suggestionSchema.parse(input);
    return trackFound(auth, d.accountId, d.merchantKey, d.direction);
  });
}

// -------------------------------------------------------------------------------------------------
// Subscription audit
// -------------------------------------------------------------------------------------------------

const foundSubscriptionSchema = z.object({ accountId: z.uuid(), merchantKey: z.string().min(1).max(200) });
const seriesIdSchema = z.object({ id: z.uuid() });

/** Track a subscription the audit found (a detected bill), as a subscription. */
export async function trackSubscriptionAction(input: z.input<typeof foundSubscriptionSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = foundSubscriptionSchema.parse(input);
    return trackFound(auth, d.accountId, d.merchantKey, "out", { subscription: true, windows: AUDIT_WINDOWS });
  });
}

/**
 * "Keep it": the person still wants this subscription, so the signs that arose so far go quiet (for a
 * year; a later price rise still shows). A found one is tracked as a subscription on the way.
 */
export async function keepSubscriptionAction(input: { id: string } | z.input<typeof foundSubscriptionSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    if ("id" in input) {
      const d = seriesIdSchema.parse(input);
      await requireEditableSeries(auth, d.id);
      await db.update(recurringSeries).set({ reviewedAt: new Date(), updatedAt: new Date() }).where(eq(recurringSeries.id, d.id));
      done();
      return null;
    }
    const d = foundSubscriptionSchema.parse(input);
    await trackFound(auth, d.accountId, d.merchantKey, "out", { subscription: true, reviewed: true, windows: AUDIT_WINDOWS });
    return null;
  });
}

/** Set a tracked subscription's amount to its latest price, worked out here from its charges. */
export async function updateSubscriptionPriceAction(input: { id: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = seriesIdSchema.parse(input);
    await requireEditableSeries(auth, d.id);
    const household = await getHousehold(auth.user.householdId);
    const audit = await getSubscriptionAudit(auth, "all", todayISO(household.timezone), household.timezone);
    const row = audit.rows.find((r) => r.seriesId === d.id);
    if (!row || row.staleTrackedCents === null) throw new UserFacingError("Its amount already matches the latest charge.");
    await db.update(recurringSeries).set({ amountCents: -row.priceCents, updatedAt: new Date() }).where(eq(recurringSeries.id, d.id));
    done();
    return { priceCents: row.priceCents };
  });
}

/** Mark a tracked bill as a subscription, or not (it stays tracked either way). */
export async function setSubscriptionAction(input: { id: string; isSubscription: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ id: z.uuid(), isSubscription: z.boolean() }).parse(input);
    const s = await requireEditableSeries(auth, d.id);
    if (d.isSubscription && s.amountCents >= 0) throw new UserFacingError("Only a bill can be a subscription.");
    await db.update(recurringSeries).set({ isSubscription: d.isSubscription, updatedAt: new Date() }).where(eq(recurringSeries.id, d.id));
    done();
    return null;
  });
}

export async function dismissSuggestionAction(input: z.input<typeof suggestionSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = suggestionSchema.parse(input);
    const { found, account } = await findSuggestion(auth, d.accountId, d.merchantKey, d.direction);
    await db.insert(recurringSeries).values({
      householdId: auth.user.householdId,
      accountId: account.id,
      scope: account.visibility === "shared" ? "family" : "personal",
      ownerUserId: auth.user.id,
      name: found.payee,
      payee: found.payee,
      merchantKey: found.merchantKey,
      amountCents: found.amountCents,
      frequency: found.frequency,
      anchorDate: found.anchorDate,
      isActive: false,
      isAutoDetected: true,
      dismissedAt: new Date(),
    });
    done();
    return null;
  });
}
