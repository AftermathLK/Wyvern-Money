"use server";

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AuthorizationError, getHousehold, requireAccountAccess, requireSession, type AuthContext } from "@/lib/auth/dal";
import { decryptString, encryptString } from "@/lib/crypto";
import { todayISO } from "@/lib/dates";
import { db } from "@/lib/db";
import { accountMembers, accounts, emailCards, emailLinks, emailMessages } from "@/lib/db/schema";
import { emailPasswordAad } from "@/lib/email/aad";
import { IMAP_PORTS, imapSource, mayUseLocalMail, MAIL_ERROR_TEXT, MailError, mailErrorKind } from "@/lib/email/imap";
import { afterAlertsApplied, applyWaitingAlerts, checkEmailInbox, type CheckSummary } from "@/lib/email/ingest";
import { bankLabel } from "@/lib/email/parsers";
import { cardAccountProblem } from "@/lib/email/plan";
import { ensureSharedMembership } from "@/lib/finance/sharing";
import { typedToBalance } from "@/lib/finance/typed-balance";
import { parseMoneyToCents } from "@/lib/money";
import { getOrCreateManualConnection } from "@/lib/providers/manual/connection";
import { upsertAccountSnapshot } from "@/lib/providers/snapshots";
import { runAction, UserFacingError } from "./result";
import { runSave } from "./run-save";

/**
 * Bank alert emails: a person's own alerts inbox and the cards its alerts name. Everything here
 * is the caller's own; another member's inbox or card is "Unknown", whatever the role. The inbox
 * password is checked against the mail server before it's saved and never sent back.
 */

function done() {
  for (const p of ["/import/email", "/transactions", "/accounts", "/accounts/coverage", "/overview"]) revalidatePath(p);
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;

const linkSchema = z.object({
  host: z.string().trim().max(253),
  port: z.number().int(),
  username: z.string().trim().min(1, "Enter the inbox's email address.").max(254).regex(NO_CONTROL, "That address has characters it can't have."),
  /** Required the first time and when the server or address changes; empty keeps the saved one. */
  password: z.string().max(256).regex(NO_CONTROL, "That password has characters it can't have.").optional(),
  mailbox: z.string().trim().max(200).regex(NO_CONTROL, "That folder name has characters it can't have.").optional(),
});

function mailFailure(e: unknown): never {
  throw new UserFacingError(e instanceof MailError ? e.message : MAIL_ERROR_TEXT[mailErrorKind(e)]);
}

/** Set up (or change) the caller's alerts inbox: signed in to once, read-only, before it's saved. */
export async function saveEmailLinkAction(input: z.input<typeof linkSchema>) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = linkSchema.parse(input);
    const host = d.host.toLowerCase().replace(/\.$/, "");
    if (!HOST_RE.test(host)) throw new UserFacingError("Enter the mail server's name, like imap.gmail.com.");
    if (!(IMAP_PORTS as readonly number[]).includes(d.port)) throw new UserFacingError("Use port 993 (or 143 with STARTTLS).");
    const mailbox = d.mailbox || "INBOX";
    const existing = await db.query.emailLinks.findFirst({ where: eq(emailLinks.userId, auth.user.id) });
    const aad = emailPasswordAad(auth.user.id);
    // Gmail shows app passwords in groups of four ("abcd efgh ijkl mnop"); the spaces aren't part of it.
    let password = host === "imap.gmail.com" ? (d.password ?? "").replace(/\s+/g, "") : (d.password ?? "");
    if (!password) {
      if (!existing) throw new UserFacingError("Enter the inbox's app password.");
      if (existing.host !== host || existing.username !== d.username || existing.port !== d.port) {
        throw new UserFacingError("Enter the password again when changing the server or address, so it only goes where you meant it to.");
      }
      try {
        password = decryptString(existing.encryptedPassword, aad);
      } catch {
        throw new UserFacingError("Enter the password again.");
      }
    }
    await imapSource({ host, port: d.port, username: d.username, password, mailbox, allowLocal: mayUseLocalMail(auth.user.role) })
      .verify()
      .catch(mailFailure);
    const moved = !existing || existing.host !== host || existing.port !== d.port || existing.username !== d.username || existing.mailbox !== mailbox;
    const values = {
      host,
      port: d.port,
      username: d.username,
      mailbox,
      encryptedPassword: encryptString(password, aad),
      enabled: true,
      lastError: null,
      updatedAt: new Date(),
      // Another inbox (or folder) starts from its last 60 days; emails already read are skipped.
      ...(moved ? { uidValidity: null, lastUid: 0 } : {}),
    };
    await db
      .insert(emailLinks)
      .values({ userId: auth.user.id, householdId: auth.user.householdId, ...values })
      .onConflictDoUpdate({ target: emailLinks.userId, set: values });
    done();
    return { username: d.username, host };
  });
}

/** Stop reading the inbox. What was recorded stays, and so do the cards and their accounts. */
export async function removeEmailLinkAction() {
  return runAction(async () => {
    const auth = await requireSession();
    await db.delete(emailLinks).where(eq(emailLinks.userId, auth.user.id));
    done();
    return null;
  });
}

export async function setEmailLinkEnabledAction(input: { enabled: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const { enabled } = z.object({ enabled: z.boolean() }).parse(input);
    const [row] = await db
      .update(emailLinks)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(emailLinks.userId, auth.user.id))
      .returning({ userId: emailLinks.userId });
    if (!row) throw new UserFacingError("Set up your alerts inbox first.");
    done();
    return { enabled };
  });
}

/** Read the inbox now instead of waiting for the next scheduled check. */
export async function checkEmailNowAction() {
  return runAction<CheckSummary>(async () => {
    const auth = await requireSession();
    const link = await db.query.emailLinks.findFirst({ where: eq(emailLinks.userId, auth.user.id) });
    if (!link) throw new UserFacingError("Set up your alerts inbox first.");
    if (link.lastCheckedAt && Date.now() - link.lastCheckedAt.getTime() < 15_000) {
      throw new UserFacingError("It was checked a moment ago. Try again in a few seconds.");
    }
    const summary = await checkEmailInbox(auth.user.id).catch(mailFailure);
    done();
    return summary;
  });
}

/** One of the caller's own cards; anyone else's is unknown. */
async function ownCard(auth: AuthContext, cardId: string) {
  const card = await db.query.emailCards.findFirst({ where: and(eq(emailCards.id, cardId), eq(emailCards.userId, auth.user.id)) });
  if (!card) throw new AuthorizationError("Unknown card.");
  return card;
}

async function applyCard(auth: AuthContext, cardId: string) {
  const r = await applyWaitingAlerts(auth.user, { cardId });
  await afterAlertsApplied(auth.user.householdId, r.touched);
  return { imported: r.imported, duplicates: r.duplicates, stillWaiting: r.stillWaiting };
}

/**
 * Send a card's alerts to an account the caller can edit (a manual cash or card account), or to
 * none (they wait). Alerts already waiting for it are applied now, oldest first.
 */
export async function assignEmailCardAction(input: { cardId: string; accountId: string | null }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ cardId: z.uuid(), accountId: z.uuid().nullable() }).parse(input);
    await ownCard(auth, d.cardId);
    if (d.accountId) {
      const { account } = await requireAccountAccess(auth, d.accountId, "editor");
      const problem = cardAccountProblem(account);
      if (problem) throw new UserFacingError(problem);
    }
    await db.update(emailCards).set({ accountId: d.accountId, ignored: false, updatedAt: new Date() }).where(eq(emailCards.id, d.cardId));
    const applied = d.accountId ? await applyCard(auth, d.cardId) : { imported: 0, duplicates: 0, stillWaiting: 0 };
    done();
    return applied;
  });
}

const newAccountSchema = z.object({
  cardId: z.uuid(),
  name: z.string().trim().min(1, "Name the account.").max(80),
  visibility: z.enum(["personal", "shared"]),
  /** What the card owes today, when known (a credit balance is negative); else its next statement notice sets it. */
  owed: z.string().trim().max(32).optional(),
});

/** A new manual card account for this card, with its alerts going there. */
export async function createEmailCardAccountAction(input: z.input<typeof newAccountSchema>, saveId?: string) {
  return runSave(saveId, input, async () => {
    const auth = await requireSession();
    const d = newAccountSchema.parse(input);
    const card = await ownCard(auth, d.cardId);
    let owed: number | null = null;
    if (d.owed) {
      const parsed = parseMoneyToCents(d.owed);
      if (parsed === null) throw new UserFacingError("Enter what the card owes, like 1,250.50, or leave it empty.");
      owed = typedToBalance(parsed, "credit_card");
    }
    const conn = await getOrCreateManualConnection(auth.user);
    const household = await getHousehold(auth.user.householdId);
    const today = todayISO(household.timezone);
    const accountId = await db.transaction(async (tx) => {
      const [acct] = await tx
        .insert(accounts)
        .values({
          householdId: auth.user.householdId,
          connectionId: conn.id,
          provider: "manual",
          externalId: `manual:${randomUUID()}`,
          createdByUserId: auth.user.id,
          name: d.name,
          institutionName: bankLabel(card.bank),
          mask: card.last4,
          accountClass: "credit_card",
          currency: household.baseCurrency,
          currentBalanceCents: owed ?? 0,
          balanceUpdatedAt: new Date(),
          visibility: d.visibility,
        })
        .returning({ id: accounts.id });
      await tx.insert(accountMembers).values({ accountId: acct.id, userId: auth.user.id, accessLevel: "owner" });
      if (d.visibility === "shared") await ensureSharedMembership(tx, acct.id, auth.user.householdId);
      // Without a balance today, the first statement notice sets it (a 0 here would outrank it).
      if (owed !== null) await upsertAccountSnapshot(tx, acct.id, today, owed, "manual");
      await tx.update(emailCards).set({ accountId: acct.id, ignored: false, updatedAt: new Date() }).where(eq(emailCards.id, card.id));
      return acct.id;
    });
    const applied = await applyCard(auth, card.id);
    done();
    return { accountId, ...applied };
  });
}

/** Leave a card's alerts alone (those waiting are set aside), or read them again from now on. */
export async function setEmailCardIgnoredAction(input: { cardId: string; ignored: boolean }) {
  return runAction(async () => {
    const auth = await requireSession();
    const d = z.object({ cardId: z.uuid(), ignored: z.boolean() }).parse(input);
    await ownCard(auth, d.cardId);
    await db.transaction(async (tx) => {
      await tx.update(emailCards).set({ ignored: d.ignored, updatedAt: new Date() }).where(eq(emailCards.id, d.cardId));
      if (d.ignored) {
        await tx
          .update(emailMessages)
          .set({ outcome: "ignored", reason: "You chose to leave this card's alerts alone." })
          .where(and(eq(emailMessages.cardId, d.cardId), eq(emailMessages.userId, auth.user.id), eq(emailMessages.outcome, "waiting")));
      }
    });
    done();
    return { ignored: d.ignored };
  });
}
