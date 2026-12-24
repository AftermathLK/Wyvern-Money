ALTER TYPE "public"."notification_type" ADD VALUE 'subscription' BEFORE 'connection_error';--> statement-breakpoint
ALTER TABLE "recurring_series" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "notify_subscriptions" boolean DEFAULT true NOT NULL;