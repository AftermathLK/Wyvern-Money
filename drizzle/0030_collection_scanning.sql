CREATE TABLE "collection_settings" (
	"household_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_psa_token" text,
	"psa_day" varchar(10),
	"psa_used" integer DEFAULT 0 NOT NULL,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "identify_cards" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "collection_items" ADD COLUMN "grader" varchar(10);--> statement-breakpoint
ALTER TABLE "collection_items" ADD COLUMN "cert_number" varchar(20);--> statement-breakpoint
ALTER TABLE "collection_settings" ADD CONSTRAINT "collection_settings_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_settings" ADD CONSTRAINT "collection_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_grader_check" CHECK ("collection_items"."grader" is null or "collection_items"."grader" in ('psa', 'cgc', 'bgs', 'sgc', 'pcgs', 'ngc', 'other'));--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_cert_check" CHECK ("collection_items"."cert_number" is null or ("collection_items"."grader" is not null and "collection_items"."quantity" = 1));