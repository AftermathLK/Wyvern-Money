ALTER TABLE "households" ADD COLUMN "paperless_addresses" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "login_attempts" ADD COLUMN "peer_address" text;--> statement-breakpoint
CREATE INDEX "login_attempts_peer_idx" ON "login_attempts" USING btree ("peer_address","attempted_at");--> statement-breakpoint
-- The Paperless servers people had linked before the list existed stay allowed (a link's address is stored as the URL parser wrote it).
UPDATE "households" AS h SET "paperless_addresses" = l.servers FROM (
  SELECT "household_id", array_agg(DISTINCT substring("base_url" from '^https?://[^/]+')) AS servers FROM "paperless_links" GROUP BY 1
) AS l WHERE l."household_id" = h."id";--> statement-breakpoint
-- A two-factor setup that was begun without the password and never finished: it starts again, now kept in memory until a code confirms it.
UPDATE "users" SET "totp_secret_encrypted" = NULL, "totp_last_step" = NULL WHERE NOT "totp_enabled" AND "totp_secret_encrypted" IS NOT NULL;
