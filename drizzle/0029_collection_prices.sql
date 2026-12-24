ALTER TYPE "public"."notification_type" ADD VALUE 'collectible' BEFORE 'connection_error';--> statement-breakpoint
CREATE TABLE "collectible_prices" (
	"source" varchar(16) NOT NULL,
	"card_id" text NOT NULL,
	"variant" varchar(40) NOT NULL,
	"day" date NOT NULL,
	"usd_cents" bigint,
	"eur_cents" bigint,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collectible_prices_source_card_id_variant_day_pk" PRIMARY KEY("source","card_id","variant","day")
);
--> statement-breakpoint
CREATE TABLE "collection_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" varchar(10) NOT NULL,
	"paid_on" date NOT NULL,
	"label" text NOT NULL,
	"cents" bigint NOT NULL,
	"receipt_id" uuid,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_costs_kind_check" CHECK ("collection_costs"."kind" in ('other', 'selling')),
	CONSTRAINT "collection_costs_cents_check" CHECK ("collection_costs"."cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "collection_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"uploaded_by_user_id" uuid,
	"file_name" varchar(160) NOT NULL,
	"content_type" varchar(40) NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_receipts_account_sha_unique" UNIQUE("account_id","sha256")
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "notify_collectibles" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "collection_items" ADD COLUMN "pricing" jsonb;--> statement-breakpoint
ALTER TABLE "collection_items" ADD COLUMN "alerts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "collection_costs" ADD CONSTRAINT "collection_costs_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_costs" ADD CONSTRAINT "collection_costs_item_id_collection_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collection_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_costs" ADD CONSTRAINT "collection_costs_receipt_id_collection_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."collection_receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_costs" ADD CONSTRAINT "collection_costs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_receipts" ADD CONSTRAINT "collection_receipts_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_receipts" ADD CONSTRAINT "collection_receipts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_receipts" ADD CONSTRAINT "collection_receipts_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_costs_item_idx" ON "collection_costs" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "collection_costs_receipt_idx" ON "collection_costs" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "collection_receipts_household_idx" ON "collection_receipts" USING btree ("household_id");