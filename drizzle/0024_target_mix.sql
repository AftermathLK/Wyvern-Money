CREATE TABLE "investment_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"scope" "ownership_scope" NOT NULL,
	"owner_user_id" uuid,
	"weights" jsonb NOT NULL,
	"band_bps" integer DEFAULT 500 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_targets_owner_unique" UNIQUE NULLS NOT DISTINCT("household_id","scope","owner_user_id"),
	CONSTRAINT "investment_targets_owner_check" CHECK (("investment_targets"."scope" = 'family') = ("investment_targets"."owner_user_id" is null))
);
--> statement-breakpoint
ALTER TABLE "investment_targets" ADD CONSTRAINT "investment_targets_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_targets" ADD CONSTRAINT "investment_targets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;