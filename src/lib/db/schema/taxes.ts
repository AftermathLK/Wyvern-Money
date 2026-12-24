import { bigint, boolean, date, index, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, households, updatedAt, users } from "./auth";
import { paystubSourceEnum } from "./enums";

/** One money figure of a paystub: this period's amount and the year to date (both optional). */
const figure = (name: string) => ({
  current: bigint(`${name}_cents`, { mode: "number" }),
  ytd: bigint(`ytd_${name}_cents`, { mode: "number" }),
});
const gross = figure("gross");
const net = figure("net");
const federal = figure("federal");
const state = figure("state");
const local = figure("local");
const socialSecurity = figure("social_security");
const medicare = figure("medicare");
const otherTax = figure("other_tax");
const retirement = figure("retirement");
const roth = figure("roth");
const hsa = figure("hsa");
const benefits = figure("benefits");
const medical = figure("medical");
const dental = figure("dental");
const vision = figure("vision");
const afterTax = figure("after_tax");
const imputed = figure("imputed");
const employerHsa = figure("employer_hsa");
const untaxed = figure("untaxed");

/** One account the net pay went to, as the stub prints it (last digits of the account, amount). */
export interface PaystubDepositSplit {
  last4: string | null;
  cents: number;
}

/** One line of the earnings box (regular pay, overtime, a bonus…), as the stub prints it. */
export interface PaystubEarningLine {
  label: string;
  /** Decimal strings ("80.00", "31.25"). */
  hours: string | null;
  rate: string | null;
  cents: number | null;
  ytd: number | null;
  untaxed: boolean;
}

/**
 * Paystubs: the figures only (the PDF is read in the browser or as Paperless's text, never stored).
 * Always personal to the person who added them: no one else in the household sees them, whatever
 * their role (the household backup carries them like everything else).
 */
export const paystubs = pgTable(
  "paystubs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    source: paystubSourceEnum("source").notNull(),
    /** `file:<sha256 of the PDF>` or `paperless:<document id>`; null when typed in. One per owner. */
    sourceRef: text("source_ref"),
    /** File name or Paperless title, for the person's own reference. */
    title: text("title"),
    employer: text("employer").notNull(),
    payDate: date("pay_date", { mode: "string" }).notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    grossCents: gross.current,
    ytdGrossCents: gross.ytd,
    netCents: net.current,
    ytdNetCents: net.ytd,
    federalCents: federal.current,
    ytdFederalCents: federal.ytd,
    stateCents: state.current,
    ytdStateCents: state.ytd,
    localCents: local.current,
    ytdLocalCents: local.ytd,
    socialSecurityCents: socialSecurity.current,
    ytdSocialSecurityCents: socialSecurity.ytd,
    medicareCents: medicare.current,
    ytdMedicareCents: medicare.ytd,
    /** Other payroll taxes (state disability, family leave, unemployment). */
    otherTaxCents: otherTax.current,
    ytdOtherTaxCents: otherTax.ytd,
    /** Pre-tax retirement: 401(k), 403(b), 457, pension. */
    retirementCents: retirement.current,
    ytdRetirementCents: retirement.ytd,
    /** Roth 401(k) and other after-tax retirement. */
    rothCents: roth.current,
    ytdRothCents: roth.ytd,
    hsaCents: hsa.current,
    ytdHsaCents: hsa.ytd,
    /** Other pre-tax benefits: FSA, commuter, life (section 125). Stubs saved before 2026-12-08 hold medical, dental and vision here too. */
    benefitsCents: benefits.current,
    ytdBenefitsCents: benefits.ytd,
    /** Pre-tax health, dental and vision insurance (in an after-tax box they go to afterTax). */
    medicalCents: medical.current,
    ytdMedicalCents: medical.ytd,
    dentalCents: dental.current,
    ytdDentalCents: dental.ytd,
    visionCents: vision.current,
    ytdVisionCents: vision.ytd,
    /** Other after-tax deductions: life insurance, voluntary benefits, dues, loan repayments, garnishments. */
    afterTaxCents: afterTax.current,
    ytdAfterTaxCents: afterTax.ytd,
    /** In gross but never paid: imputed income (group-term life over $50,000, …). Taxable. */
    imputedCents: imputed.current,
    ytdImputedCents: imputed.ytd,
    /** In gross but never paid: the employer's HSA contribution. Not taxed (W-2 box 12 W). */
    employerHsaCents: employerHsa.current,
    ytdEmployerHsaCents: employerHsa.ytd,
    /** In gross and paid, but not taxed: reimbursements and other pay the stub marks as excluded. */
    untaxedCents: untaxed.current,
    ytdUntaxedCents: untaxed.ytd,
    /** Where the net pay went, when the stub lists accounts: each line's amount and the account's last digits. */
    depositSplit: jsonb("deposit_split").$type<PaystubDepositSplit[]>(),
    /** The earnings box's lines, for the pay history; null when the stub was typed in or saved before they were kept. */
    earnings: jsonb("earnings").$type<PaystubEarningLine[]>(),
    /** Gross minus the deductions found equalled net pay when it was saved. */
    addsUp: boolean("adds_up").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("paystubs_owner_date_idx").on(t.ownerUserId, t.payDate),
    uniqueIndex("paystubs_owner_source_unique").on(t.ownerUserId, t.sourceRef),
  ],
);

/**
 * What a person told the 401(k) & HSA page about their yearly limits. Always theirs alone, like the
 * paystubs.
 */
export const contributionSettings = pgTable("contribution_settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  /** For the catch-up from 50 (401(k)) and 55 (HSA). */
  birthYear: smallint("birth_year"),
  /** Which HSA limit counts: `self` or `family` coverage. */
  hsaCoverage: text("hsa_coverage").$type<"self" | "family">(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A person's own Paperless-ngx link: where it is, which tag marks paystubs, and an API token
 * (AES-GCM, AAD `paperless-token:<userId>`, never sent to the browser). Each person links their own,
 * so the paystubs it brings in are theirs.
 */
export const paperlessLinks = pgTable("paperless_links", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: uuid("household_id")
    .notNull()
    .references(() => households.id, { onDelete: "cascade" }),
  baseUrl: text("base_url").notNull(),
  tagName: text("tag_name").notNull().default("paystub"),
  encryptedToken: text("encrypted_token").notNull(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
