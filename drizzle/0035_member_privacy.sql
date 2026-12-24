ALTER TABLE "provider_configs" ADD COLUMN "key_holder_user_id" uuid;--> statement-breakpoint
ALTER TABLE "rules" ADD COLUMN "written_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_configs" ADD CONSTRAINT "provider_configs_key_holder_user_id_users_id_fk" FOREIGN KEY ("key_holder_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rules" ADD CONSTRAINT "rules_written_by_user_id_users_id_fk" FOREIGN KEY ("written_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- A merged feed (hidden behind the account it was merged into) is never open to more people than that account: one whose account was
-- made personal after the merge kept its old sharing, and unmerging it handed notes written since to the people it was shared with.
UPDATE "accounts" AS feed SET "visibility" = 'personal' FROM "accounts" AS kept
WHERE feed."merged_into_id" = kept."id" AND kept."visibility" = 'personal' AND feed."visibility" = 'shared';
