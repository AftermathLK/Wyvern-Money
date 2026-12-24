import { and, asc, eq, gte, inArray, isNotNull, lte, ne, notLike, or, sql } from "drizzle-orm";
import { getAccountAccess, hasAccess, InactiveAccountError, recheckActiveAccounts, systemAuthFor, type SessionUser } from "@/lib/auth/access";
import { decryptString, sha256Hex } from "@/lib/crypto";
import { cardClosings } from "@/lib/data/cards";
import { addDays, todayISO, type ISODate } from "@/lib/dates";
import { db, type Tx } from "@/lib/db";
import { accounts, emailCards, emailLinks, emailMessages, households, rules, transactions, users, type EmailOutcome } from "@/lib/db/schema";
import { afterLedgerSave } from "@/lib/finance/after-save";
import { categorize, loadCategorizationContext } from "@/lib/finance/categorize";
import { insertPlannedSplits } from "@/lib/finance/splits";
import { lockAccounts, recordBalance, shiftBalance } from "@/lib/finance/entry-balance";
import { countAsOfThen } from "@/lib/finance/statement-balance";
import { entryMovesBalance } from "@/lib/finance/manual-entries";
import { normalizeMerchant } from "@/lib/finance/merchant";
import { loggableError } from "@/lib/log-error";
import { notify } from "@/lib/notify/engine";
import { emailPasswordAad } from "./aad";
import { imapSource, mayUseLocalMail, MAIL_ERROR_TEXT, MailError, mailErrorKind, type MailBatch, type MailSource } from "./imap";
import { decodeEmail, type DecodedEmail } from "./message";
import { bankLabel, parserForDomain, TRANSACTION_KINDS, type ParsedAlert } from "./parsers";
import type { BankParser, ParseResult } from "./parsers/types";
import {
  alertAmountCents,
  alertDescription,
  cardAccountProblem,
  claimKeepsRow,
  EMAIL_BALANCE_SOURCE,
  EMAIL_DUPLICATE_DAYS,
  EMAIL_ID_PREFIX,
  emailExternalId,
  pickDuplicate,
  statementBalanceCents,
  statementDay,
} from "./plan";
import { checkSender } from "./sender";

/**
 * Reads a person's alerts inbox and records what its bank alerts say (cron-safe). Every email is
 * looked at once (`email_messages`, keyed by its Message-ID): mail from a bank whose signature checks
 * out is read by that bank's parser; a purchase, payment or credit becomes a transaction in the
 * account the person chose for the card, a statement notice its balance. Alerts for a card with no
 * account yet wait (with what they said) until the person picks one. Nothing is ever sent to the AI.
 */

export interface CheckSummary {
  read: number;
  imported: number;
  duplicates: number;
  waiting: number;
  ignored: number;
  rejected: number;
  unreadable: number;
  /** More mail was left for the next check. */
  more: boolean;
}

const emptySummary = (): CheckSummary => ({ read: 0, imported: 0, duplicates: 0, waiting: 0, ignored: 0, rejected: 0, unreadable: 0, more: false });

/** Stored on a transaction an alert recorded. */
export interface EmailRowPayload {
  source: "email";
  /** Whose alerts inbox it came from. */
  userId: string;
  bank: string;
  template: string | null;
  kind: string;
  movesBalance: boolean;
}

interface Ctx {
  user: SessionUser;
  timeZone: string;
}

// One check per person at a time (the cron job and "Check now" may overlap).
const running = new Map<string, Promise<unknown>>();
async function exclusive<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const next = (running.get(userId) ?? Promise.resolve()).catch(() => {}).then(fn);
  running.set(userId, next);
  try {
    return await next;
  } finally {
    if (running.get(userId) === next) running.delete(userId);
  }
}

async function activeUser(userId: string): Promise<SessionUser | null> {
  const [u] = await db
    .select({
      id: users.id,
      householdId: users.householdId,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      avatarColor: users.avatarColor,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.isActive, true)));
  return u ?? null;
}

async function householdTimeZone(householdId: string): Promise<string> {
  const h = await db.query.households.findFirst({ where: eq(households.id, householdId), columns: { timezone: true } });
  return h?.timezone ?? "UTC";
}

type MessageInsert = typeof emailMessages.$inferInsert;

async function saveMessage(values: MessageInsert): Promise<string | null> {
  const [row] = await db.insert(emailMessages).values(values).onConflictDoNothing().returning({ id: emailMessages.id });
  return row?.id ?? null;
}

/** The person's card row for this bank and last four, created the first time an alert names it. */
async function cardFor(user: SessionUser, bank: string, last4: string, cardName: string | null) {
  const [created] = await db
    .insert(emailCards)
    .values({ householdId: user.householdId, userId: user.id, bank, last4, cardName })
    .onConflictDoNothing()
    .returning();
  if (created) return { card: created, isNew: true };
  const card = await db.query.emailCards.findFirst({
    where: and(eq(emailCards.userId, user.id), eq(emailCards.bank, bank), eq(emailCards.last4, last4)),
  });
  if (!card) throw new Error("email card vanished");
  if (cardName && !card.cardName) {
    await db.update(emailCards).set({ cardName, updatedAt: new Date() }).where(eq(emailCards.id, card.id));
  }
  return { card, isNew: false };
}

type ReadOutcome = { outcome: EmailOutcome | "seen"; newCardId?: string };

type Reading =
  | { kind: "other" }
  | { kind: "rejected"; parser: BankParser; reason: string }
  | { kind: "parsed"; parser: BankParser; r: ParseResult }
  | { kind: "failed" };

/** Which bank sent it, whether the sender checks out, and what it says (no database). */
function readAlert({ alert, headers, read }: DecodedEmail): Reading {
  const parser = parserForDomain(alert.fromDomain);
  if (!parser) return { kind: "other" };
  const sender = checkSender(headers, alert.fromDomain, parser.domains);
  if (!sender.ok) return { kind: "rejected", parser, reason: sender.reason };
  return { kind: "parsed", parser, r: parser.parse(read()) };
}

/** Look at one email: who sent it, what it says, which card. Applying it to an account comes after. */
async function readOne(ctx: Ctx, uidValidity: string, m: MailBatch["messages"][number]): Promise<ReadOutcome> {
  const { user } = ctx;
  const base = { householdId: user.householdId, userId: user.id, receivedAt: m.receivedAt };
  if (!m.raw && m.missing) {
    const id = await saveMessage({
      ...base,
      messageKey: sha256Hex(`${user.id}|missing|${uidValidity}|${m.uid}`),
      outcome: "unreadable",
      reason: "The mail server didn't send this email's contents.",
    });
    return { outcome: id ? "unreadable" : "seen" };
  }
  if (!m.raw) {
    const id = await saveMessage({
      ...base,
      messageKey: sha256Hex(`${user.id}|too-big|${uidValidity}|${m.uid}`),
      outcome: "ignored",
      reason: "Too big to be a bank alert (attachments?).",
    });
    return { outcome: id ? "ignored" : "seen" };
  }
  // Only a decoding failure is an unreadable email. Database failures must stop the batch.
  const d = await decodeEmail(m.raw, { userId: user.id, receivedAt: m.receivedAt, timeZone: ctx.timeZone }).catch((err) => {
    console.error("[email] could not decode an email", loggableError(err));
    return null;
  });
  if (!d) {
    const id = await saveMessage({
      ...base, messageKey: sha256Hex(`${user.id}|failed|${uidValidity}|${m.uid}`),
      outcome: "unreadable", reason: "Wyvern Money couldn't decode this email.",
    });
    return { outcome: id ? "unreadable" : "seen" };
  }
  const seen = await db.query.emailMessages.findFirst({
    where: and(eq(emailMessages.userId, user.id), eq(emailMessages.messageKey, d.messageKey)),
    columns: { id: true },
  });
  if (seen) return { outcome: "seen" };
  const record = async (values: Omit<MessageInsert, "householdId" | "userId" | "receivedAt" | "messageKey">): Promise<ReadOutcome> => {
    const id = await saveMessage({ ...base, messageKey: d.messageKey, senderDomain: d.alert.fromDomain || null, ...values });
    return { outcome: id ? values.outcome : "seen" };
  };

  // Reading the email is plain code (no database): if it throws on an odd email, that email is recorded
  // as unreadable and the inbox moves past it, instead of failing again on every check. Database
  // failures stay outside this, so they still stop the batch before the cursor moves.
  let reading: Reading;
  try {
    reading = readAlert(d);
  } catch (err) {
    console.error("[email] could not read an email", loggableError(err));
    reading = { kind: "failed" };
  }
  if (reading.kind === "failed") return record({ outcome: "unreadable", reason: "Wyvern Money couldn't read this email." });
  if (reading.kind === "other") return record({ outcome: "ignored", reason: "Not from a bank Wyvern Money reads." });
  if (reading.kind === "rejected") return record({ bank: reading.parser.bank, outcome: "rejected", reason: reading.reason });
  const { parser, r } = reading;
  if (r.status !== "alert") return record({ bank: parser.bank, template: r.template, outcome: r.status, reason: r.reason });

  const { card, isNew } = await cardFor(user, parser.bank, r.alert.last4, r.alert.cardName);
  const common = { bank: parser.bank, template: r.template, kind: r.alert.kind, cardId: card.id, details: { ...r.alert } as Record<string, unknown> };
  if (card.ignored) return record({ ...common, outcome: "ignored", reason: "You chose to leave this card's alerts alone." });
  // Waiting until applied (right below when the card has an account, else once the person picks one).
  const res = await record({ ...common, outcome: "waiting", reason: card.accountId ? null : "Choose the account this card's alerts go to." });
  return isNew ? { ...res, newCardId: card.id } : res;
}

export interface ApplySummary {
  imported: number;
  duplicates: number;
  stillWaiting: number;
  /** Accounts changed, with the earliest day each changed on. */
  touched: Map<string, ISODate>;
}

/**
 * Apply the person's waiting alerts to their cards' accounts (all cards, or one), oldest first.
 * An account that can't take them any more (archived, merged, no longer editable, synced) leaves
 * them waiting with the reason.
 */
export async function applyWaitingAlerts(user: SessionUser, opts: { cardId?: string } = {}): Promise<ApplySummary> {
  const out: ApplySummary = { imported: 0, duplicates: 0, stillWaiting: 0, touched: new Map() };
  const waiting = await db
    .select({ message: emailMessages, card: emailCards })
    .from(emailMessages)
    .innerJoin(emailCards, eq(emailCards.id, emailMessages.cardId))
    .where(
      and(
        eq(emailMessages.userId, user.id),
        eq(emailMessages.outcome, "waiting"),
        isNotNull(emailCards.accountId),
        eq(emailCards.ignored, false),
        opts.cardId ? eq(emailCards.id, opts.cardId) : undefined,
      ),
    )
    .orderBy(asc(emailMessages.receivedAt), asc(emailMessages.createdAt));
  if (!waiting.length) return out;

  const auth = systemAuthFor(user);
  const usable = new Map<string, { account: typeof accounts.$inferSelect; problem: null } | { account: null; problem: string }>();
  for (const accountId of new Set(waiting.map((w) => w.card.accountId!))) {
    const access = await getAccountAccess(auth, accountId);
    const problem = !access || !hasAccess(access.accessLevel, "editor") ? "You can no longer add to the card's account." : cardAccountProblem(access.account);
    usable.set(accountId, problem || !access ? { account: null, problem: problem ?? "" } : { account: access.account, problem: null });
  }

  for (const { message, card } of waiting) {
    const target = usable.get(card.accountId!)!;
    if (!target.account) {
      if (message.reason !== target.problem) await db.update(emailMessages).set({ reason: target.problem }).where(eq(emailMessages.id, message.id));
      out.stillWaiting++;
      continue;
    }
    try {
      const res = await applyOne(user, message, target.account);
      if (res === "imported") out.imported++;
      else if (res === "duplicate") out.duplicates++;
      else out.stillWaiting++;
      if (res !== "waiting") {
        const date = (message.details as unknown as Partial<ParsedAlert> | null)?.date ?? todayISO(await householdTimeZone(user.householdId));
        const prev = out.touched.get(target.account.id);
        if (!prev || date < prev) out.touched.set(target.account.id, date);
      }
    } catch (err) {
      console.error("[email] could not apply an alert", loggableError(err));
      out.stillWaiting++;
    }
  }
  return out;
}

/** The card's account still takes entries (checked again inside the write's transaction). */
async function stillActive(trx: Tx, accountId: string): Promise<boolean> {
  try {
    await recheckActiveAccounts(trx, [accountId]);
    return true;
  } catch (err) {
    if (err instanceof InactiveAccountError) return false;
    throw err;
  }
}

/** An alert whose purchase was here before it, in an import undone or an entry deleted since: its row counts from when the alert came (`countAsOfThen`). */
interface GivenBack {
  givenBack?: true;
}

async function applyOne(
  user: SessionUser,
  message: typeof emailMessages.$inferSelect,
  account: typeof accounts.$inferSelect,
): Promise<"imported" | "duplicate" | "waiting"> {
  const alert = message.details as unknown as (ParsedAlert & GivenBack) | null;
  if (!alert || !message.bank) return "waiting";
  const moves = entryMovesBalance(account);

  if (alert.kind === "statement") {
    const day = statementDay(alert, account.accountClass === "credit_card" ? await cardClosings(account) : { closings: [], closingDay: null });
    if (alert.balanceCents === null || !day) return "waiting";
    const balance = statementBalanceCents(account.accountClass, alert.balanceCents);
    return db.transaction(async (trx) => {
      await lockAccounts(trx, [account.id]);
      if (!(await stillActive(trx, account.id))) return "waiting";
      const [still] = await trx.select({ outcome: emailMessages.outcome }).from(emailMessages)
        .where(eq(emailMessages.id, message.id)).for("update");
      if (still?.outcome !== "waiting") return "waiting";
      const res = await recordBalance(trx, account.id, day, balance, EMAIL_BALANCE_SOURCE);
      await trx
        .update(emailMessages)
        .set({
          outcome: "imported",
          reason: res.recorded ? null : "That day already had a balance recorded, which stays.",
          details: { ...alert, date: day, accountId: account.id, balanceRecorded: res.recorded },
        })
        .where(and(eq(emailMessages.id, message.id), eq(emailMessages.outcome, "waiting")));
      return "imported" as const;
    });
  }

  if (!TRANSACTION_KINDS.has(alert.kind)) return "waiting";
  const amountCents = alertAmountCents(alert);
  if (amountCents === null || !alert.date) return "waiting";
  const date = alert.date;
  const description = alertDescription(alert, bankLabel(message.bank));
  const merchantKey = normalizeMerchant(description).key;

  return db.transaction(async (trx) => {
    await lockAccounts(trx, [account.id]);
    // The account may have been archived or merged since it was checked: the alert keeps waiting.
    if (!(await stillActive(trx, account.id))) return "waiting";
    // Another process may have applied it meanwhile.
    const [still] = await trx
      .select({ outcome: emailMessages.outcome })
      .from(emailMessages)
      .where(eq(emailMessages.id, message.id))
      .for("update");
    if (still?.outcome !== "waiting") return "waiting";

    // The same purchase may already be here: synced before the card moved to alerts, imported from
    // a statement, entered by hand, or reported by another member's alerts inbox.
    const nearby = await trx
      .select({ id: transactions.id, date: transactions.date, amountCents: transactions.amountCents, merchantKey: transactions.merchantKey })
      .from(transactions)
      .where(
        and(
          eq(transactions.accountId, account.id),
          eq(transactions.amountCents, amountCents),
          gte(transactions.date, addDays(date, -EMAIL_DUPLICATE_DAYS)),
          lte(transactions.date, addDays(date, EMAIL_DUPLICATE_DAYS)),
          or(notLike(transactions.externalId, `${EMAIL_ID_PREFIX}%`), sql`${transactions.rawPayload}->>'userId' is distinct from ${user.id}`),
        ),
      );
    // Rows other alerts already matched or created. Another member's alert for this same card leaves
    // its row open (both get the card's alerts, so it may be this purchase); see `claimKeepsRow`.
    const me = { userId: user.id, bank: message.bank, last4: alert.last4 ?? null };
    const claims = nearby.length
      ? await trx
          .select({ id: emailMessages.transactionId, userId: emailMessages.userId, bank: emailCards.bank, last4: emailCards.last4 })
          .from(emailMessages)
          .leftJoin(emailCards, eq(emailCards.id, emailMessages.cardId))
          .where(
            and(
              inArray(
                emailMessages.transactionId,
                nearby.map((n) => n.id),
              ),
              ne(emailMessages.id, message.id),
            ),
          )
      : [];
    const claimed = new Set(claims.filter((c) => claimKeepsRow(c, me)).map((c) => c.id!));
    const dup = pickDuplicate({ date, amountCents, merchantKey: merchantKey || null }, nearby, claimed);
    if (dup) {
      await trx
        .update(emailMessages)
        .set({ outcome: "duplicate", transactionId: dup.id, reason: "Already in the account.", details: { ...alert, accountId: account.id } })
        .where(eq(emailMessages.id, message.id));
      return "duplicate" as const;
    }

    const ctx = await loadCategorizationContext(trx, user.householdId, merchantKey ? [merchantKey] : []);
    const auto = categorize(ctx, { accountId: account.id, amountCents, description, merchantName: alert.merchant });
    const payload: EmailRowPayload = { source: "email", userId: user.id, bank: message.bank!, template: message.template, kind: alert.kind, movesBalance: moves };
    const [row] = await trx
      .insert(transactions)
      .values({
        householdId: user.householdId,
        accountId: account.id,
        externalId: emailExternalId(message.messageKey),
        date,
        amountCents,
        currency: account.currency,
        rawDescription: description,
        payee: auto.payee || description,
        merchantKey: auto.merchantKey || merchantKey || null,
        categoryId: auto.categoryId,
        isSplit: !!auto.split,
        categorizedBy: auto.categorizedBy,
        needsReview: !!auto.categoryId && auto.needsReview,
        tags: auto.tags,
        isTransfer: auto.isTransfer,
        isExcluded: auto.isExcluded,
        status: "posted",
        rawPayload: payload,
        ...(alert.givenBack ? { createdAt: message.createdAt } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: transactions.id });
    if (!row) {
      // Recorded already (the same email applied twice): point at that row.
      const [existing] = await trx
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.accountId, account.id), eq(transactions.externalId, emailExternalId(message.messageKey))));
      await trx
        .update(emailMessages)
        .set({ outcome: "duplicate", transactionId: existing?.id ?? null, reason: "Already in the account.", details: { ...alert, accountId: account.id } })
        .where(eq(emailMessages.id, message.id));
      return "duplicate" as const;
    }
    if (auto.split) await insertPlannedSplits(trx, [{ transactionId: row.id, amountCents, parts: auto.split }]);
    for (const ruleId of auto.matchedRuleIds) {
      await trx
        .update(rules)
        .set({ matchCount: sql`${rules.matchCount} + 1`, lastMatchedAt: new Date() })
        .where(eq(rules.id, ruleId));
    }
    if (moves && alert.givenBack) await countAsOfThen(trx, account.id, row.id);
    else if (moves) await shiftBalance(trx, account.id, date, amountCents);
    await trx
      .update(emailMessages)
      .set({ outcome: "imported", transactionId: row.id, reason: null, details: { ...alert, accountId: account.id } })
      .where(eq(emailMessages.id, message.id));
    return "imported" as const;
  });
}

/** After alerts changed accounts: transfers (a card payment pairs with its checking side), history. */
export async function afterAlertsApplied(householdId: string, touched: Map<string, ISODate>) {
  if (!touched.size) return;
  const since = [...touched.values()].sort()[0];
  await afterLedgerSave(householdId, [...touched.keys()], since);
}

export interface GivenBackAlert {
  id: string;
  userId: string;
}

/**
 * Transactions are about to go with the import that brought them, or because the person who typed one deletes it: alerts that came after them and found their purchase there wait
 * again. Called before they are deleted; `applyAgain` records them once that is saved.
 */
export async function alertsWaitAgain(trx: Tx, transactionIds: string[]): Promise<GivenBackAlert[]> {
  if (!transactionIds.length) return [];
  return trx
    .update(emailMessages)
    .set({ outcome: "waiting", transactionId: null, reason: null, details: sql`${emailMessages.details} || '{"givenBack": true}'::jsonb` })
    .where(and(inArray(emailMessages.transactionId, transactionIds), eq(emailMessages.outcome, "duplicate")))
    .returning({ id: emailMessages.id, userId: emailMessages.userId });
}

/** How many of these alerts are in their account again. Never throws: one that isn't yet waits for the next look at the inbox. */
export async function applyAgain(messages: GivenBackAlert[]): Promise<number> {
  if (!messages.length) return 0;
  try {
    for (const userId of new Set(messages.map((m) => m.userId))) {
      const user = await activeUser(userId);
      if (!user) continue;
      await exclusive(userId, async () => afterAlertsApplied(user.householdId, (await applyWaitingAlerts(user)).touched));
    }
    const back = await db
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(and(inArray(emailMessages.id, messages.map((m) => m.id)), eq(emailMessages.outcome, "imported")));
    return back.length;
  } catch (err) {
    console.error("[email] could not apply alerts again", loggableError(err));
    return 0;
  }
}

async function noteFailure(user: SessionUser, kind: ReturnType<typeof mailErrorKind>, lastSuccessAt: Date | null) {
  // A network blip isn't worth a notice; a day without reaching the inbox is.
  if (kind === "network" && lastSuccessAt && Date.now() - lastSuccessAt.getTime() < 24 * 3_600_000) return;
  await notify({
    householdId: user.householdId,
    userIds: [user.id],
    type: "connection_error",
    severity: kind === "auth" ? "critical" : "warning",
    title: "Your bank alerts inbox couldn't be checked",
    body: MAIL_ERROR_TEXT[kind],
    url: "/import/email",
    dedupeKey: `email-inbox:${user.id}:${todayISO(await householdTimeZone(user.householdId))}`,
    gate: "notifyConnectionErrors",
  }).catch((err) => console.error("[email] could not send the inbox notice", loggableError(err)));
}

/**
 * Check one person's alerts inbox: read new mail, apply what can be applied. `source` replaces the
 * IMAP reader (tests); `notifyErrors` is for the background job ("Check now" shows them instead).
 * Throws a `MailError` when the inbox can't be read.
 */
export async function checkEmailInbox(userId: string, opts: { source?: MailSource; notifyErrors?: boolean; now?: Date } = {}): Promise<CheckSummary> {
  return exclusive(userId, async () => {
    const summary = emptySummary();
    const link = await db.query.emailLinks.findFirst({ where: eq(emailLinks.userId, userId) });
    const user = link ? await activeUser(userId) : null;
    if (!link || !user || user.householdId !== link.householdId) return summary;
    const now = opts.now ?? new Date();
    const timeZone = await householdTimeZone(user.householdId);

    const sameInbox = and(
      eq(emailLinks.userId, userId), eq(emailLinks.householdId, link.householdId),
      eq(emailLinks.host, link.host), eq(emailLinks.port, link.port), eq(emailLinks.username, link.username),
      eq(emailLinks.mailbox, link.mailbox), eq(emailLinks.lastUid, link.lastUid),
      sql`${emailLinks.uidValidity} is not distinct from ${link.uidValidity}`,
    );
    let batch: MailBatch;
    try {
      let source = opts.source;
      if (!source) {
        let password: string;
        try {
          password = decryptString(link.encryptedPassword, emailPasswordAad(userId));
        } catch {
          // Encrypted under another key (APP_ENCRYPTION_KEY changed): the password must be entered again.
          throw new MailError("auth");
        }
        source = imapSource({ host: link.host, port: link.port, username: link.username, password, mailbox: link.mailbox, allowLocal: mayUseLocalMail(user.role) });
      }
      batch = await source.fetchNew({ uidValidity: link.uidValidity, lastUid: link.lastUid }, { now });
    } catch (err) {
      const kind = mailErrorKind(err);
      if (kind === "other") console.error("[email] inbox check failed", loggableError(err));
      await db.update(emailLinks).set({ lastCheckedAt: now, lastError: kind, updatedAt: now }).where(sameInbox);
      if (opts.notifyErrors) await noteFailure(user, kind, link.lastSuccessAt);
      throw err instanceof MailError ? err : new MailError(kind);
    }

    const ctx: Ctx = { user, timeZone };
    const newCards: string[] = [];
    for (const m of batch.messages) {
      const r = await readOne(ctx, batch.uidValidity, m);
      if (r.outcome === "seen") continue;
      summary.read++;
      if (r.outcome === "ignored") summary.ignored++;
      else if (r.outcome === "rejected") summary.rejected++;
      else if (r.outcome === "unreadable") summary.unreadable++;
      if (r.newCardId) newCards.push(r.newCardId);
    }
    summary.more = batch.more;
    const advanced = await db
      .update(emailLinks)
      .set({ uidValidity: batch.uidValidity, lastUid: batch.lastUid, lastCheckedAt: now, lastSuccessAt: now, lastError: null, updatedAt: now })
      .where(sameInbox).returning({ id: emailLinks.userId });
    if (!advanced.length) return summary;

    const applied = await applyWaitingAlerts(user);
    summary.imported = applied.imported;
    summary.duplicates = applied.duplicates;
    const [w] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(emailMessages)
      .where(and(eq(emailMessages.userId, user.id), eq(emailMessages.outcome, "waiting")));
    summary.waiting = w?.n ?? 0;
    await afterAlertsApplied(user.householdId, applied.touched);

    for (const cardId of newCards) {
      const card = await db.query.emailCards.findFirst({ where: eq(emailCards.id, cardId) });
      if (!card || card.accountId || card.ignored) continue;
      await notify({
        householdId: user.householdId,
        userIds: [user.id],
        type: "system",
        severity: "info",
        title: "A new card showed up in your bank alerts",
        body: `${bankLabel(card.bank)} ····${card.last4}${card.cardName ? ` (${card.cardName})` : ""}: choose the account its alerts go to.`,
        url: "/import/email",
        dedupeKey: `email-card:${card.id}`,
      }).catch((err) => console.error("[email] could not send the new-card notice", loggableError(err)));
    }
    if (summary.unreadable && opts.notifyErrors) {
      await notify({
        householdId: user.householdId,
        userIds: [user.id],
        type: "system",
        severity: "warning",
        title: "A bank alert couldn't be read",
        body: "Its layout may have changed. Nothing was recorded from it; check the account against the next statement.",
        url: "/import/email",
        dedupeKey: `email-unreadable:${user.id}:${todayISO(timeZone)}`,
      }).catch((err) => console.error("[email] could not send the unreadable notice", loggableError(err)));
    }
    return summary;
  });
}

/** Background job: every enabled alerts inbox, a few batches each when mail piled up. */
export async function runEmailAlertsJob(): Promise<string> {
  const links = await db
    .select({ userId: emailLinks.userId })
    .from(emailLinks)
    .innerJoin(users, and(eq(users.id, emailLinks.userId), eq(users.isActive, true)))
    .where(eq(emailLinks.enabled, true));
  let imported = 0;
  let waiting = 0;
  let failed = 0;
  for (const { userId } of links) {
    let left = 0;
    try {
      for (let round = 0; round < 5; round++) {
        const s = await checkEmailInbox(userId, { notifyErrors: true });
        imported += s.imported;
        left = s.waiting;
        if (!s.more) break;
      }
    } catch {
      failed++;
    }
    waiting += left;
  }
  return `${links.length} inbox(es), ${imported} alert(s) recorded, ${failed} failed${waiting ? `, ${waiting} waiting for a card's account` : ""}`;
}
