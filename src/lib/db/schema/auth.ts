import { sql } from "drizzle-orm";
import type { OverviewLayout } from "@/lib/finance/overview-layout";
import {
  bigint,
  bigserial,
  boolean,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { userRoleEnum } from "./enums";
import type { RecoveryCode, SplitShares } from "./types";

export const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const households = pgTable("households", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  baseCurrency: varchar("base_currency", { length: 3 }).notNull().default("USD"),
  timezone: text("timezone").notNull().default("UTC"),
  /** Default household expense split ratio for shared expenses (userId -> bps). */
  defaultSplit: jsonb("default_split").$type<SplitShares | null>(),
  /** Pair opposite, equal amounts in two accounts automatically (after syncs and imports). */
  transferAutoMatch: boolean("transfer_auto_match").notNull().default(true),
  /** Days apart two sides may be for automatic pairing. */
  transferWindowDays: smallint("transfer_window_days").notNull().default(3),
  /** Days apart two sides may be to be suggested for review. */
  transferSuggestDays: smallint("transfer_suggest_days").notNull().default(10),
  /** After a sync, let the AI review new transfer suggestions (shared accounts only). */
  transferAiAuto: boolean("transfer_ai_auto").notNull().default(true),
  /** Paperless servers any member may link (`http://192.168.1.10:8000`): an owner's or admin's own joins by itself. */
  paperlessAddresses: text("paperless_addresses").array().notNull().default(sql`'{}'::text[]`),
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    /** Always stored lower-cased. */
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    role: userRoleEnum("role").notNull().default("member"),
    /** scrypt$N$r$p$salt$hash — null only for proxy-SSO-only accounts. */
    passwordHash: text("password_hash"),
    avatarColor: text("avatar_color"),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    /** Last accepted TOTP time-step (replay protection). */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    totpRecoveryCodes: jsonb("totp_recovery_codes")
      .$type<RecoveryCode[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    isActive: boolean("is_active").notNull().default(true),
    /** Their Overview: cards shown, order, widths (`OverviewLayout`); null = the default. */
    overviewLayout: jsonb("overview_layout").$type<OverviewLayout>(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email), index("users_household_idx").on(t.householdId)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 hex of the opaque cookie token. The raw token is never stored. */
    tokenHash: text("token_hash").notNull(),
    /** Password verified but TOTP still required. */
    mfaPending: boolean("mfa_pending").notNull().default(false),
    userAgent: text("user_agent"),
    ipAddress: text("ip_address"),
    createdAt: createdAt(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("sessions_token_hash_unique").on(t.tokenHash), index("sessions_user_idx").on(t.userId)],
);

export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    email: text("email").notNull(),
    /** What the last proxy said, or the connection's own address (`clientAddress`). */
    ipAddress: text("ip_address").notNull(),
    /** The connection's own address, which can't be made up; a proxy's is the same for everyone. */
    peerAddress: text("peer_address"),
    success: boolean("success").notNull(),
    reason: text("reason"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("login_attempts_email_idx").on(t.email, t.attemptedAt),
    index("login_attempts_ip_idx").on(t.ipAddress, t.attemptedAt),
    index("login_attempts_peer_idx").on(t.peerAddress, t.attemptedAt),
  ],
);

/**
 * A person's passkeys (WebAuthn credentials). Only the public key is kept: nothing here signs anyone in
 * without the device. A passkey works only on the host it was made on (`rp_id`), so one made on the
 * Tailscale address doesn't work on another.
 */
export const passkeys = pgTable(
  "passkeys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The authenticator's credential id, base64url. */
    credentialId: text("credential_id").notNull(),
    /** COSE public key, base64url. */
    publicKey: text("public_key").notNull(),
    /** The authenticator's signature counter (0 for most synced passkeys). */
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    transports: jsonb("transports").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The host it was made on (WebAuthn relying party id). */
    rpId: text("rp_id").notNull(),
    name: text("name").notNull(),
    /** Synced to the person's other devices (iCloud Keychain, Google Password Manager…). */
    backedUp: boolean("backed_up").notNull().default(false),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("passkeys_credential_unique").on(t.credentialId), index("passkeys_user_idx").on(t.userId)],
);

/**
 * A person's read-only AI access tokens (`/api/mcp`). Only the SHA-256 of the token is kept; it reads
 * what its person sees, their own personal accounts only with `include_personal`. Credentials like
 * sessions, so not in household backups (a restore revokes them).
 */
export const aiAccessTokens = pgTable(
  "ai_access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** SHA-256 of the whole token, hex. */
    tokenHash: text("token_hash").notNull(),
    /** The token's first characters, to tell tokens apart (`dm_AbC4…`). */
    hint: text("hint").notNull(),
    includePersonal: boolean("include_personal").notNull().default(false),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("ai_access_tokens_hash_unique").on(t.tokenHash), index("ai_access_tokens_user_idx").on(t.userId)],
);

export const inviteTokens = pgTable(
  "invite_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    email: text("email"),
    role: userRoleEnum("role").notNull().default("member"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedByUserId: uuid("used_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("invite_tokens_hash_unique").on(t.tokenHash)],
);

/** Key/value system configuration (VAPID keys, trusted-proxy toggle, scheduler state ...). */
export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});
