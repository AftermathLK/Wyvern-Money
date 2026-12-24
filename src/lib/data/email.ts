import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getAccountAccess, hasAccess, listAccessibleAccounts, type AuthContext } from "@/lib/auth/access";
import { db } from "@/lib/db";
import { emailCards, emailLinks, emailMessages, transactions, type AccountClass, type EmailOutcome } from "@/lib/db/schema";
import { MAIL_ERROR_TEXT, type MailErrorKind } from "@/lib/email/imap";
import { BANK_PARSERS, bankLabel, type AlertKind, type ParsedAlert } from "@/lib/email/parsers";
import { alertAmountCents, cardAccountProblem } from "@/lib/email/plan";
import type { Cents } from "@/lib/money";

/**
 * Reads for the Email alerts page: the caller's own inbox, cards and emails, never anyone else's
 * (whatever the role). A card's account shows only while the caller can still see it.
 */

export interface EmailLinkView {
  host: string;
  port: number;
  username: string;
  mailbox: string;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  /** What went wrong on the last check, in our words. */
  error: string | null;
}

export interface EmailCardView {
  id: string;
  bank: string;
  bankLabel: string;
  last4: string;
  cardName: string | null;
  ignored: boolean;
  account: { id: string; name: string } | null;
  /** Why alerts can't go to the chosen account right now. */
  accountProblem: string | null;
  waiting: number;
  recorded: number;
  /** Recorded from alerts and not yet confirmed by an imported statement. */
  unconfirmed: number;
  lastAlertAt: string | null;
}

export interface EmailAccountChoice {
  id: string;
  name: string;
  accountClass: AccountClass;
  visibility: "personal" | "shared";
}

export interface EmailMessageView {
  id: string;
  receivedAt: string;
  bankLabel: string | null;
  senderDomain: string | null;
  last4: string | null;
  kind: AlertKind | null;
  outcome: EmailOutcome;
  reason: string | null;
  /** As stored: a purchase negative, a payment or credit positive. */
  amountCents: Cents | null;
  /** A statement's printed balance (owed positive). */
  balanceCents: Cents | null;
  date: string | null;
}

export interface EmailAlertsPageData {
  link: EmailLinkView | null;
  cards: EmailCardView[];
  accountChoices: EmailAccountChoice[];
  recent: EmailMessageView[];
  banks: { label: string; domains: string[] }[];
}

const RECENT = 60;

export async function getEmailAlertsPageData(auth: AuthContext): Promise<EmailAlertsPageData> {
  const me = auth.user.id;
  const [link, cardRows, accessible, recentRows] = await Promise.all([
    db.query.emailLinks.findFirst({ where: eq(emailLinks.userId, me) }),
    db.select().from(emailCards).where(eq(emailCards.userId, me)).orderBy(emailCards.bank, emailCards.last4),
    listAccessibleAccounts(auth, "all"),
    db
      .select({ message: emailMessages, last4: emailCards.last4 })
      .from(emailMessages)
      .leftJoin(emailCards, eq(emailCards.id, emailMessages.cardId))
      .where(eq(emailMessages.userId, me))
      .orderBy(desc(emailMessages.receivedAt), desc(emailMessages.createdAt))
      .limit(RECENT),
  ]);

  const cardIds = cardRows.map((c) => c.id);
  const counts = cardIds.length
    ? await db
        .select({
          cardId: emailMessages.cardId,
          waiting: sql<number>`(count(*) filter (where ${emailMessages.outcome} = 'waiting'))::int`,
          recorded: sql<number>`(count(*) filter (where ${emailMessages.outcome} = 'imported'))::int`,
          unconfirmed: sql<number>`(count(*) filter (where ${emailMessages.outcome} = 'imported' and ${transactions.status} = 'posted'))::int`,
          last: sql<string | null>`max(${emailMessages.receivedAt})::text`,
        })
        .from(emailMessages)
        .leftJoin(transactions, eq(transactions.id, emailMessages.transactionId))
        .where(and(eq(emailMessages.userId, me), inArray(emailMessages.cardId, cardIds)))
        .groupBy(emailMessages.cardId)
    : [];
  const countOf = new Map(counts.map((c) => [c.cardId, c]));

  const cards: EmailCardView[] = [];
  for (const c of cardRows) {
    let account: EmailCardView["account"] = null;
    let accountProblem: string | null = null;
    if (c.accountId) {
      const access = await getAccountAccess(auth, c.accountId);
      if (!access || !hasAccess(access.accessLevel, "editor")) accountProblem = "You can no longer add to the account this card used. Choose another.";
      else {
        account = { id: access.account.id, name: access.account.name };
        accountProblem = cardAccountProblem(access.account);
      }
    }
    const n = countOf.get(c.id);
    cards.push({
      id: c.id,
      bank: c.bank,
      bankLabel: bankLabel(c.bank),
      last4: c.last4,
      cardName: c.cardName,
      ignored: c.ignored,
      account,
      accountProblem,
      waiting: n?.waiting ?? 0,
      recorded: n?.recorded ?? 0,
      unconfirmed: n?.unconfirmed ?? 0,
      lastAlertAt: n?.last ? new Date(n.last).toISOString() : null,
    });
  }

  const accountChoices: EmailAccountChoice[] = accessible
    .filter((a) => hasAccess(a.accessLevel, "editor") && !a.isHidden && cardAccountProblem(a) === null)
    .map((a) => ({ id: a.id, name: a.name, accountClass: a.accountClass, visibility: a.visibility }));

  const recent: EmailMessageView[] = recentRows.map(({ message: m, last4 }) => {
    const alert = m.details as unknown as Partial<ParsedAlert> | null;
    const kind = (m.kind as AlertKind | null) ?? null;
    return {
      id: m.id,
      receivedAt: m.receivedAt.toISOString(),
      bankLabel: m.bank ? bankLabel(m.bank) : null,
      senderDomain: m.bank ? null : m.senderDomain,
      last4: last4 ?? alert?.last4 ?? null,
      kind,
      outcome: m.outcome,
      reason: m.reason,
      amountCents: kind && alert ? alertAmountCents({ kind, amountCents: alert.amountCents ?? null }) : null,
      balanceCents: kind === "statement" ? (alert?.balanceCents ?? null) : null,
      date: alert?.date ?? null,
    };
  });

  return {
    link: link
      ? {
          host: link.host,
          port: link.port,
          username: link.username,
          mailbox: link.mailbox,
          enabled: link.enabled,
          lastCheckedAt: link.lastCheckedAt?.toISOString() ?? null,
          lastSuccessAt: link.lastSuccessAt?.toISOString() ?? null,
          error: link.lastError ? (MAIL_ERROR_TEXT[link.lastError as MailErrorKind] ?? MAIL_ERROR_TEXT.other) : null,
        }
      : null,
    cards,
    accountChoices,
    recent,
    banks: BANK_PARSERS.map((p) => ({ label: p.label, domains: [...p.domains] })),
  };
}

/** "Export my data": the caller's inbox settings (never the password) and cards. */
export async function emailForExport(auth: AuthContext) {
  const [link, cards] = await Promise.all([
    db.query.emailLinks.findFirst({ where: eq(emailLinks.userId, auth.user.id) }),
    db.select().from(emailCards).where(eq(emailCards.userId, auth.user.id)).orderBy(emailCards.bank, emailCards.last4),
  ]);
  return {
    link: link
      ? {
          host: link.host,
          port: link.port,
          username: link.username,
          mailbox: link.mailbox,
          enabled: link.enabled,
          lastSuccessAt: link.lastSuccessAt?.toISOString() ?? null,
        }
      : null,
    cards: cards.map((c) => ({ bank: bankLabel(c.bank), last4: c.last4, cardName: c.cardName, accountId: c.accountId, ignored: c.ignored })),
  };
}
