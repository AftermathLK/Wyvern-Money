"use server";

import { randomUUID } from "node:crypto";
import { and, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AuthorizationError,
  getHousehold,
  inactiveReason,
  recheckActiveAccounts,
  requireAccountAccess,
  requireSession,
  type AuthContext,
} from "@/lib/auth/dal";
import { addDays, todayISO } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { allowLockedChanges, setActor } from "@/lib/db/actor";
import { statementCount } from "@/lib/finance/statement-locks";
import { accountBalanceSnapshots, accountClassEnum, accountMembers, accounts, holdings, users } from "@/lib/db/schema";
import type { AccountClass } from "@/lib/db/schema/enums";
import { afterLedgerSave } from "@/lib/finance/after-save";
import { DERIVED_SOURCE, rebuildDerivedBalances } from "@/lib/finance/balance-history";
import { lockAccounts } from "@/lib/finance/entry-balance";
import { storedCashFlowChoice } from "@/lib/finance/cash-flow";
import { isCollectionAccount } from "@/lib/finance/collections";
import { accountSide } from "@/lib/finance/duplicates";
import { lockAccountRows } from "@/lib/finance/row-locks";
import { foldAccountInto, lockAccountGroups, promoteSource, unfoldAccount } from "@/lib/finance/merge";
import { flipAccountPolarity, flipBalances } from "@/lib/finance/polarity";
import { closeMergedFeeds, ensureSharedMembership } from "@/lib/finance/sharing";
import { detectTransfers, releasePartners } from "@/lib/finance/transfers";
import { sideChangeTurnsSign, typedToBalance } from "@/lib/finance/typed-balance";
import { formatCents, parseMoneyToCents } from "@/lib/money";
import { MANUAL_ACCOUNT_CLASSES } from "@/lib/providers/manual";
import { getOrCreateManualConnection } from "@/lib/providers/manual/connection";
import { upsertAccountSnapshot } from "@/lib/providers/snapshots";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

function done() {
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/overview");
}

async function householdToday(auth: AuthContext) {
  const household = await getHousehold(auth.user.householdId);
  return todayISO(household.timezone);
}

/** Owner-only: personal <-> shared, the feeds merged into it included when it becomes personal. Sharing backfills member rows (default editor). */
export async function setAccountVisibilityAction(input: { accountId: string; visibility: "personal" | "shared" }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid(), visibility: z.enum(["personal", "shared"]) }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    await db.transaction(async (tx) => {
      // A merge under way finishes first, so the feed it adds is closed too.
      await lockAccountGroups(tx, auth.user.householdId);
      const [row] = await tx
        .update(accounts)
        .set({ visibility: d.visibility, updatedAt: new Date() })
        .where(and(eq(accounts.id, account.id), isNull(accounts.mergedIntoId)))
        .returning({ id: accounts.id });
      if (!row) throw new UserFacingError("This copy is merged into another account and follows its sharing.");
      if (d.visibility === "shared") await ensureSharedMembership(tx, account.id, auth.user.householdId);
      else await closeMergedFeeds(tx, account.id);
    });
    done();
    return null;
  });
}

/** Owner-only: set another member's level on a shared account (editor | viewer). */
export async function setAccountMemberLevelAction(input: { accountId: string; userId: string; level: "editor" | "viewer" }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid(), userId: z.uuid(), level: z.enum(["editor", "viewer"]) }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (d.userId === auth.user.id) throw new UserFacingError("You already own this account.");
    const member = await db.query.users.findFirst({
      where: and(eq(users.id, d.userId), eq(users.householdId, auth.user.householdId)),
    });
    if (!member) throw new AuthorizationError();
    await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      const [row] = await tx.select({ mergedIntoId: accounts.mergedIntoId }).from(accounts).where(eq(accounts.id, account.id));
      if (!row || row.mergedIntoId) throw new UserFacingError("This copy is merged into another account and follows its sharing.");
      await tx
        .insert(accountMembers)
        .values({ accountId: account.id, userId: member.id, accessLevel: d.level })
        .onConflictDoUpdate({
          target: [accountMembers.accountId, accountMembers.userId],
          set: { accessLevel: d.level },
          // Never downgrade an owner row through this path.
          setWhere: ne(accountMembers.accessLevel, "owner"),
        });
      await closeMergedFeeds(tx, account.id);
    });
    done();
    return null;
  });
}

const settingsSchema = z.object({
  accountId: z.uuid(),
  customName: z.string().trim().max(80).nullable().optional(),
  includeInNetWorth: z.boolean().optional(),
  countInCashFlow: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  isHidden: z.boolean().optional(),
  accountClass: z.enum(accountClassEnum.enumValues).optional(),
});

/**
 * Owner-only account settings: rename, class, net-worth and cash-flow inclusion, archive, hide from lists. A hand-kept
 * account that turns from something owned into something owed (or back) takes its balance and history along
 * (`sideChangeTurnsSign`); a synced one's sign is its feed's (Invert sign).
 */
export async function updateAccountSettingsAction(input: z.input<typeof settingsSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = settingsSchema.parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (d.accountClass !== undefined && d.accountClass !== account.accountClass && isCollectionAccount(account)) {
      throw new UserFacingError("A collection stays a collection: its balance is its items'.");
    }
    const patch: Partial<typeof accounts.$inferInsert> = { updatedAt: new Date() };
    if (d.customName !== undefined) patch.customName = d.customName || null;
    if (d.includeInNetWorth !== undefined) patch.includeInNetWorth = d.includeInNetWorth;
    if (d.isArchived !== undefined) patch.isArchived = d.isArchived;
    if (d.isHidden !== undefined) patch.isHidden = d.isHidden;
    if (d.accountClass !== undefined) patch.accountClass = d.accountClass;
    // Cash flow: stored only when it differs from the class's default, so a class change carries the default along.
    const stored = d.countInCashFlow ?? account.countInCashFlow;
    if ((d.countInCashFlow !== undefined || d.accountClass !== undefined) && stored !== null) {
      patch.countInCashFlow = storedCashFlowChoice(d.accountClass ?? account.accountClass, stored);
    }
    const to = d.accountClass;
    let turned = false;
    if (to === undefined || to === account.accountClass) {
      await db.update(accounts).set(patch).where(eq(accounts.id, account.id));
    } else {
      await db.transaction(async (tx) => {
        await lockAccountGroups(tx, auth.user.householdId);
        const [current] = await tx.select().from(accounts).where(eq(accounts.id, account.id)).for("update");
        if (!current) throw new UserFacingError("This account no longer exists.");
        if (current.provider === "manual" && accountSide(current.accountClass) !== accountSide(to)) turned = await turnToSide(tx, current, to);
        await tx.update(accounts).set(patch).where(eq(accounts.id, account.id));
      });
      await rebuildDerivedBalances(db, [account.id]);
    }
    done();
    return { turned };
  });
}

/** A hand-kept account changes sides: its balance and recorded days turn their sign when they need to. Whether they did. */
async function turnToSide(tx: Tx, account: typeof accounts.$inferSelect, to: AccountClass): Promise<boolean> {
  const [held] = await tx.select({ id: holdings.id }).from(holdings).where(eq(holdings.accountId, account.id)).limit(1);
  if (held) throw new UserFacingError("This account's balance is its holdings', and a debt can't hold any. Remove them on Investments first.");
  // A balance of zero says nothing about the days before it: the last one that wasn't zero does.
  const [last] = account.currentBalanceCents
    ? [{ cents: account.currentBalanceCents }]
    : await tx
        .select({ cents: accountBalanceSnapshots.balanceCents })
        .from(accountBalanceSnapshots)
        .where(and(eq(accountBalanceSnapshots.accountId, account.id), ne(accountBalanceSnapshots.balanceCents, 0), ne(accountBalanceSnapshots.source, DERIVED_SOURCE)))
        .orderBy(desc(accountBalanceSnapshots.snapshotDate))
        .limit(1);
  if (!last || !sideChangeTurnsSign(last.cents, account.accountClass, to)) return false;
  if ((await statementCount(tx, [account.id])) > 0) {
    throw new UserFacingError("This account has locked statements, and this type would turn their balances around. Unlock them on Statements first.");
  }
  await flipBalances(tx, account.id);
  return true;
}

/**
 * Owner-only: flip provider polarity. Existing balance, snapshots and transactions are negated in
 * the same DB transaction so history matches future syncs; transfers are re-detected.
 */
export async function setInvertSignAction(input: { accountId: string; invertSign: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid(), invertSign: z.boolean() }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (account.invertSign === d.invertSign) return null;
    if (isCollectionAccount(account)) throw new UserFacingError("A collection's balance is its items': there's no sign to invert.");
    if (account.mergedIntoId || (await sourcesOf(account.id)) > 0) {
      throw new UserFacingError("This account is part of a merged group: unmerge it first, then invert the sign of the feed that needs it.");
    }
    if ((await statementCount(db, [account.id])) > 0) {
      throw new UserFacingError("This account has locked statements, and inverting its sign would flip their amounts. Unlock them on Statements first.");
    }
    const today = await householdToday(auth);
    await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      const [current] = await tx.select().from(accounts).where(eq(accounts.id, account.id)).for("update");
      if (!current) throw new UserFacingError("This account no longer exists.");
      if (current.invertSign === d.invertSign) return;
      const source = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.mergedIntoId, account.id)).limit(1);
      if (current.mergedIntoId || source.length || await statementCount(tx, [account.id])) {
        throw new UserFacingError("The account is merged or has locked statements. Refresh before inverting.");
      }
      if (inactiveReason(current) === "archived") throw new UserFacingError("This account is archived: restore it first, then invert its sign.");
      await setActor(tx, "person", auth.user.id);
      await lockAccountRows(tx, [account.id]);
      await flipAccountPolarity(tx, account.id, d.invertSign);
      await detectTransfers(tx, auth.user.householdId, { since: addDays(today, -730), accounts: [account.id] });
    });
    await rebuildDerivedBalances(db, [account.id]);
    done();
    return null;
  });
}

const manualAccountSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  accountClass: z.enum(MANUAL_ACCOUNT_CLASSES),
  balance: z.string().trim().max(32),
  visibility: z.enum(["personal", "shared"]),
  institutionName: z.string().trim().max(80).optional(),
});

/** Create a manual account (real estate, vehicle, cash, custom asset/liability). */
export async function createManualAccountAction(input: z.input<typeof manualAccountSchema>, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = manualAccountSchema.parse(input);
    const parsed = parseMoneyToCents(d.balance || "0");
    if (parsed === null) throw new UserFacingError("Enter a valid balance, e.g. 425000 or 1,250.50");
    const balance = typedToBalance(parsed, d.accountClass);
    const conn = await getOrCreateManualConnection(auth.user);
    const today = await householdToday(auth);
    const currency = (await getHousehold(auth.user.householdId)).baseCurrency;
    const id = await db.transaction(async (tx) => {
      const [acct] = await tx
        .insert(accounts)
        .values({
          householdId: auth.user.householdId,
          connectionId: conn.id,
          provider: "manual",
          externalId: `manual:${randomUUID()}`,
          createdByUserId: auth.user.id,
          name: d.name,
          institutionName: d.institutionName || null,
          accountClass: d.accountClass,
          currency,
          currentBalanceCents: balance,
          balanceUpdatedAt: new Date(),
          visibility: d.visibility,
        })
        .returning({ id: accounts.id });
      await tx.insert(accountMembers).values({ accountId: acct.id, userId: auth.user.id, accessLevel: "owner" });
      if (d.visibility === "shared") await ensureSharedMembership(tx, acct.id, auth.user.householdId);
      await upsertAccountSnapshot(tx, acct.id, today, balance, "manual");
      return acct.id;
    });
    done();
    return { id };
  });
}

/** Manual accounts: record today's value (editor or owner). */
export async function updateManualBalanceAction(input: { accountId: string; balance: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid(), balance: z.string().trim().min(1).max(32) }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "editor");
    if (account.provider !== "manual") throw new UserFacingError("Only manual accounts can be updated by hand.");
    if (isCollectionAccount(account)) throw new UserFacingError("A collection is worth what its items are: change them on Investments → Collections.");
    const parsed = parseMoneyToCents(d.balance);
    if (parsed === null) throw new UserFacingError("Enter a valid amount.");
    const balance = typedToBalance(parsed, account.accountClass);
    const today = await householdToday(auth);
    await db.transaction(async (tx) => {
      // Locked for update first (a share lock taken first would deadlock two saves), then checked as still active.
      await lockAccounts(tx, [account.id]);
      await recheckActiveAccounts(tx, [account.id], {
        archived: "This account is archived: restore it to record a value.",
        merged: "This feed is merged into another account: record the value there.",
      });
      await tx
        .update(accounts)
        .set({ currentBalanceCents: balance, balanceUpdatedAt: new Date(), updatedAt: new Date() })
        .where(eq(accounts.id, account.id));
      await upsertAccountSnapshot(tx, account.id, today, balance, "manual");
    });
    // The days before it are worked out from it.
    await afterLedgerSave(auth.user.householdId, [account.id], null);
    done();
    return null;
  });
}

/** Owner-only: delete a manual account (linked accounts are archived or removed via their connection). */
export async function deleteManualAccountAction(input: { accountId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid() }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (account.provider !== "manual") {
      throw new UserFacingError("Linked accounts come back on the next sync — archive it or remove the connection instead.");
    }
    // Deliberate: its locked statements go with it.
    await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      await allowLockedChanges(tx);
      await releasePartners(tx, sql`select id from transactions where account_id = ${account.id}::uuid`);
      await tx.delete(accounts).where(eq(accounts.id, account.id));
    });
    done();
    return null;
  });
}

async function sourcesOf(accountId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(accounts).where(eq(accounts.mergedIntoId, accountId));
  return row?.n ?? 0;
}

const idListSchema = z.array(z.uuid()).min(1).max(200);

/** Owner-only, several at once: leave accounts out of lists and pickers (they still count in net worth). */
export async function hideAccountsAction(input: { accountIds: string[]; hidden: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountIds: idListSchema, hidden: z.boolean() }).parse(input);
    const ids = [...new Set(d.accountIds)];
    for (const id of ids) await requireAccountAccess(auth, id, "owner");
    await db.update(accounts).set({ isHidden: d.hidden, updatedAt: new Date() }).where(inArray(accounts.id, ids));
    done();
    return { count: ids.length };
  });
}

const mergeSchema = z.object({ keepId: z.uuid(), mergeIds: z.array(z.uuid()).min(1).max(10) });

/**
 * Owner of every account involved: the duplicates become hidden sources of `keepId` that keep
 * syncing (finance/merge.ts). Shared transactions are kept once; the rest move to the kept account.
 */
export async function mergeAccountsAction(input: z.input<typeof mergeSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = mergeSchema.parse(input);
    const mergeIds = [...new Set(d.mergeIds)].filter((id) => id !== d.keepId);
    if (!mergeIds.length) throw new UserFacingError("Pick at least one other account to merge.");
    for (const id of [d.keepId, ...mergeIds]) await requireAccountAccess(auth, id, "owner");
    const today = await householdToday(auth);
    const householdId = auth.user.householdId;

    const res = await db.transaction(async (tx) => {
      await lockAccountGroups(tx, householdId);
      await setActor(tx, "merge", auth.user.id);
      // Locked in id order: an archive, an entry or another write to one of them waits for the merge, not the reverse.
      const rows = await tx
        .select()
        .from(accounts)
        .where(inArray(accounts.id, [d.keepId, ...mergeIds]))
        .orderBy(accounts.id)
        .for("update");
      const keep = rows.find((a) => a.id === d.keepId);
      if (!keep || rows.length !== mergeIds.length + 1) throw new UserFacingError("One of those accounts no longer exists.");
      const label = (a: typeof keep) => a.customName || a.name;
      for (const a of rows) {
        if (a.householdId !== householdId) throw new AuthorizationError();
        if (a.provider === "manual") throw new UserFacingError(`${label(a)} is a manual account; only synced accounts can be merged.`);
        if (a.mergedIntoId) throw new UserFacingError(`${label(a)} is already merged into another account.`);
        if (a.isArchived) throw new UserFacingError(`${label(a)} is archived: restore it first.`);
        if (a.currency !== keep.currency) throw new UserFacingError(`${label(a)} is in ${a.currency}, ${label(keep)} in ${keep.currency}.`);
        if (a.id !== keep.id && (await statementCount(tx, [a.id])) > 0) {
          throw new UserFacingError(`${label(a)} has locked statements: keep it as the account that stays, or unlock them first.`);
        }
        if (accountSide(a.accountClass) !== accountSide(keep.accountClass)) {
          throw new UserFacingError(`${label(a)} and ${label(keep)} are not the same kind of account (asset vs. debt). Fix the type in Settings first.`);
        }
        if (Math.sign(a.currentBalanceCents) * Math.sign(keep.currentBalanceCents) < 0) {
          throw new UserFacingError(
            `${label(a)} shows ${formatCents(a.currentBalanceCents, { currency: a.currency })} and ${label(keep)} ${formatCents(keep.currentBalanceCents, { currency: keep.currency })}: use "Invert sign" on the wrong one first.`,
          );
        }
      }
      await lockAccountRows(tx, [keep.id, ...mergeIds]);
      const counts = { matched: 0, moved: 0, otherName: 0, apart: 0 };
      for (const id of mergeIds) {
        // Re-read: each fold can change the kept account's balance.
        const into = (await tx.select().from(accounts).where(eq(accounts.id, d.keepId)))[0];
        const from = (await tx.select().from(accounts).where(eq(accounts.id, id)))[0];
        const r = await foldAccountInto(tx, householdId, from, into, today);
        for (const k of ["matched", "moved", "otherName", "apart"] as const) counts[k] += r[k];
      }
      await detectTransfers(tx, householdId, { since: addDays(today, -730), accounts: [d.keepId] });
      return counts;
    });
    await rebuildDerivedBalances(db, [d.keepId, ...mergeIds]);
    done();
    return res;
  });
}

/** Owner-only: take a merged feed back out of its group; it becomes a separate account again. */
export async function unmergeAccountAction(input: { accountId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid() }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (!account.mergedIntoId) throw new UserFacingError("This account is not merged.");
    const today = await householdToday(auth);
    const res = await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      await setActor(tx, "merge", auth.user.id);
      const [fresh] = await tx.select().from(accounts).where(eq(accounts.id, account.id));
      if (!fresh?.mergedIntoId) return { restored: 0, personal: false };
      await lockAccountRows(tx, [fresh.id, fresh.mergedIntoId]);
      const r = await unfoldAccount(tx, auth.user.householdId, fresh);
      await detectTransfers(tx, auth.user.householdId, { since: addDays(today, -730), accounts: [fresh.id, fresh.mergedIntoId] });
      return r;
    });
    await rebuildDerivedBalances(db, [account.id, account.mergedIntoId]);
    done();
    return res;
  });
}

/** Owner-only: show this merged feed as the account instead of the one currently shown. */
export async function makePrimaryAccountAction(input: { accountId: string }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountId: z.uuid() }).parse(input);
    const { account } = await requireAccountAccess(auth, d.accountId, "owner");
    if (!account.mergedIntoId) throw new UserFacingError("This account is already the one shown.");
    await requireAccountAccess(auth, account.mergedIntoId, "owner");
    const today = await householdToday(auth);
    await db.transaction(async (tx) => {
      await lockAccountGroups(tx, auth.user.householdId);
      await setActor(tx, "merge", auth.user.id);
      const [source] = await tx.select().from(accounts).where(eq(accounts.id, account.id));
      if (!source?.mergedIntoId) return;
      const [primary] = await tx.select().from(accounts).where(eq(accounts.id, source.mergedIntoId));
      await lockAccountRows(tx, [primary.id, source.id]);
      await promoteSource(tx, auth.user.householdId, primary, source, today);
    });
    await rebuildDerivedBalances(db, [account.id, account.mergedIntoId]);
    done();
    return null;
  });
}

/** Owner-only: these look alike but are different accounts; stop suggesting to merge them. */
export async function dismissDuplicatesAction(input: { accountIds: string[] }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ accountIds: z.array(z.uuid()).min(2).max(20) }).parse(input);
    const ids = [...new Set(d.accountIds)];
    for (const id of ids) await requireAccountAccess(auth, id, "owner");
    await db.transaction(async (tx) => {
      // Read under the lock and only this key written: what else is saved on the accounts meanwhile stays.
      await lockAccounts(tx, ids);
      const rows = await tx.select({ id: accounts.id, metadata: accounts.metadata }).from(accounts).where(inArray(accounts.id, ids));
      for (const a of rows) {
        const prev = Array.isArray(a.metadata?.notDuplicateOf) ? (a.metadata.notDuplicateOf as string[]) : [];
        const next = [...new Set([...prev, ...ids.filter((id) => id !== a.id)])];
        await tx
          .update(accounts)
          .set({ metadata: sql`jsonb_set(${accounts.metadata}, '{notDuplicateOf}', ${JSON.stringify(next)}::jsonb)`, updatedAt: new Date() })
          .where(eq(accounts.id, a.id));
      }
    });
    done();
    return null;
  });
}
