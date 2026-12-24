CREATE TYPE "public"."paystub_source" AS ENUM('upload', 'paperless', 'manual');--> statement-breakpoint
CREATE TYPE "public"."tax_line" AS ENUM('wages', 'interest', 'dividends', 'capital_gain_distributions', 'business_income', 'rental_income', 'other_income', 'estimated_federal', 'estimated_state', 'charity', 'medical', 'mortgage', 'property_tax', 'childcare', 'education', 'hsa', 'ira', 'business_expense', 'rental_expense');--> statement-breakpoint
CREATE TABLE "paperless_links" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"tag_name" text DEFAULT 'paystub' NOT NULL,
	"encrypted_token" text NOT NULL,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paystubs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"source" "paystub_source" NOT NULL,
	"source_ref" text,
	"title" text,
	"employer" text NOT NULL,
	"pay_date" date NOT NULL,
	"period_start" date,
	"period_end" date,
	"gross_cents" bigint,
	"ytd_gross_cents" bigint,
	"net_cents" bigint,
	"ytd_net_cents" bigint,
	"federal_cents" bigint,
	"ytd_federal_cents" bigint,
	"state_cents" bigint,
	"ytd_state_cents" bigint,
	"local_cents" bigint,
	"ytd_local_cents" bigint,
	"social_security_cents" bigint,
	"ytd_social_security_cents" bigint,
	"medicare_cents" bigint,
	"ytd_medicare_cents" bigint,
	"other_tax_cents" bigint,
	"ytd_other_tax_cents" bigint,
	"retirement_cents" bigint,
	"ytd_retirement_cents" bigint,
	"roth_cents" bigint,
	"ytd_roth_cents" bigint,
	"hsa_cents" bigint,
	"ytd_hsa_cents" bigint,
	"benefits_cents" bigint,
	"ytd_benefits_cents" bigint,
	"adds_up" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "tax_line" "tax_line";--> statement-breakpoint
ALTER TABLE "paperless_links" ADD CONSTRAINT "paperless_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paperless_links" ADD CONSTRAINT "paperless_links_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paystubs" ADD CONSTRAINT "paystubs_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paystubs" ADD CONSTRAINT "paystubs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "paystubs_owner_date_idx" ON "paystubs" USING btree ("owner_user_id","pay_date");--> statement-breakpoint
CREATE UNIQUE INDEX "paystubs_owner_source_unique" ON "paystubs" USING btree ("owner_user_id","source_ref");