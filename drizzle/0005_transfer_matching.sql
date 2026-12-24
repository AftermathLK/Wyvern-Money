CREATE TYPE "public"."transfer_verdict" AS ENUM('dismissed', 'ai_match', 'ai_no_match', 'ai_transfer', 'ai_not_transfer', 'ai_unsure');--> statement-breakpoint
CREATE TABLE "transfer_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"partner_id" uuid,
	"verdict" "transfer_verdict" NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_reviews_pair_unique" UNIQUE NULLS NOT DISTINCT("transaction_id","partner_id")
);
--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "transfer_auto_match" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "transfer_window_days" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "transfer_suggest_days" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "transfer_ai_auto" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "transfer_reviews" ADD CONSTRAINT "transfer_reviews_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reviews" ADD CONSTRAINT "transfer_reviews_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reviews" ADD CONSTRAINT "transfer_reviews_partner_id_transactions_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_reviews" ADD CONSTRAINT "transfer_reviews_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transfer_reviews_household_idx" ON "transfer_reviews" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "transfer_reviews_partner_idx" ON "transfer_reviews" USING btree ("partner_id");