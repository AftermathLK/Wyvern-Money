CREATE TYPE "public"."refund_status" AS ENUM('open', 'received', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'fee' BEFORE 'connection_error';--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'refund' BEFORE 'connection_error';--> statement-breakpoint
CREATE TABLE "expected_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"amount_cents" bigint NOT NULL,
	"expected_by" date NOT NULL,
	"note" text,
	"status" "refund_status" DEFAULT 'open' NOT NULL,
	"received_transaction_id" uuid,
	"received_cents" bigint,
	"received_on" date,
	"resolved_at" timestamp with time zone,
	"resolved_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "notify_fees" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "notify_refunds" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "expected_refunds" ADD CONSTRAINT "expected_refunds_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_refunds" ADD CONSTRAINT "expected_refunds_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_refunds" ADD CONSTRAINT "expected_refunds_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_refunds" ADD CONSTRAINT "expected_refunds_received_transaction_id_transactions_id_fk" FOREIGN KEY ("received_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_refunds" ADD CONSTRAINT "expected_refunds_resolved_by_user_id_users_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expected_refunds_transaction_unique" ON "expected_refunds" USING btree ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expected_refunds_received_unique" ON "expected_refunds" USING btree ("received_transaction_id");--> statement-breakpoint
CREATE INDEX "expected_refunds_household_idx" ON "expected_refunds" USING btree ("household_id","status");