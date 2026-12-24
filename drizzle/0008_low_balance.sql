ALTER TYPE "public"."notification_type" ADD VALUE 'low_balance' BEFORE 'connection_error';--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "notify_low_balance" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "low_balance_threshold_cents" bigint DEFAULT 10000 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "low_balance_days" integer DEFAULT 14 NOT NULL;