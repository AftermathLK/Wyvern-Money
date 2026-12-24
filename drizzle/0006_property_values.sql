CREATE TABLE "valuation_settings" (
	"household_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_api_key" text,
	"monthly_limit" integer DEFAULT 40 NOT NULL,
	"usage_month" text,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "valuation_settings" ADD CONSTRAINT "valuation_settings_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_settings" ADD CONSTRAINT "valuation_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;