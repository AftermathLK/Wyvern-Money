import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { createdAt, households, updatedAt, users } from "./auth";
import { emailOutcomeEnum } from "./enums";
import { transactions } from "./transactions";

/**
 * Bank alert emails (see `src/lib/email/`). Everything here belongs to one person: their alerts
 * inbox, the cards its alerts name and what became of each email. Nobody else reads it, whatever
 * the role; the transactions it records follow the visibility of the accounts they land in.
 */

/** A person's alerts inbox: a mailbox that only receives forwarded bank alerts, read over IMAP. */
export const emailLinks = pgTable("email_links", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  host: text("host").notNull(),
  port: integer("port").notNull().default(993),
  username: text("username").notNull(),
  /** AES-GCM with AAD `email-link-password:<userId>`; never sent back to the browser. */
  encryptedPassword: text("encrypted_password").notNull(),
  mailbox: text("mailbox").notNull().default("INBOX"),
  enabled: boolean("enabled").notNull().default(true),
  /** IMAP UIDVALIDITY the cursor belongs to (a change means the mailbox was rebuilt). */
  uidValidity: text("uid_validity"),
  /** Highest UID already looked at. */
  lastUid: bigint("last_uid", { mode: "number" }).notNull().default(0),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  /** A kind (`auth`, `tls`, `network`, `mailbox`, `other`), never the server's own text. */
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A card (bank + last four digits) seen in a person's alerts, and the account its alerts go to. */
export const emailCards = pgTable(
  "email_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bank: text("bank").notNull(),
    last4: text("last4").notNull(),
    /** As the alerts name it ("Example Store Visa Signature Card"). */
    cardName: text("card_name"),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
    /** The person chose to leave this card's alerts alone. */
    ignored: boolean("ignored").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("email_cards_user_card_uq").on(t.userId, t.bank, t.last4)],
);

/**
 * One email looked at, so it is never read twice. Only what the alert said is kept (and only while
 * it waits for its card's account), never the email itself.
 */
export const emailMessages = pgTable(
  "email_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** sha256 of the Message-ID (or of the whole email when it has none). */
    messageKey: text("message_key").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    senderDomain: text("sender_domain"),
    bank: text("bank"),
    /** Parser template id, e.g. `synchrony.payment`. */
    template: text("template"),
    /** `purchase`, `payment`, `credit`, `statement`, or null when nothing was read. */
    kind: text("kind"),
    outcome: emailOutcomeEnum("outcome").notNull(),
    /** Why it was left alone, rejected or unreadable (our own words). */
    reason: text("reason"),
    cardId: uuid("card_id").references(() => emailCards.id, { onDelete: "set null" }),
    transactionId: uuid("transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    /** The alert as read (`ParsedAlert`): amount, date, merchant, balance… */
    details: jsonb("details").$type<Record<string, unknown> | null>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("email_messages_user_key_uq").on(t.userId, t.messageKey), index("email_messages_user_received_idx").on(t.userId, t.receivedAt)],
);
