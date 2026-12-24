CREATE TYPE "public"."collectible_kind" AS ENUM('card', 'sealed', 'coin', 'bullion', 'other');--> statement-breakpoint
CREATE TABLE "collection_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" "collectible_kind" NOT NULL,
	"name" text NOT NULL,
	"set_name" text,
	"number" text,
	"grade" text,
	"quantity" integer DEFAULT 1 NOT NULL,
	"bought_on" date NOT NULL,
	"cost_cents" bigint DEFAULT 0 NOT NULL,
	"other_costs_cents" bigint DEFAULT 0 NOT NULL,
	"purchase_transaction_id" uuid,
	"values" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sold_on" date,
	"sale_price_cents" bigint,
	"selling_costs_cents" bigint,
	"sale_transaction_id" uuid,
	"notes" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_items_quantity_check" CHECK ("collection_items"."quantity" > 0),
	CONSTRAINT "collection_items_costs_check" CHECK ("collection_items"."cost_cents" >= 0 and "collection_items"."other_costs_cents" >= 0),
	CONSTRAINT "collection_items_sale_check" CHECK (("collection_items"."sold_on" is null and "collection_items"."sale_price_cents" is null and "collection_items"."selling_costs_cents" is null and "collection_items"."sale_transaction_id" is null)
        or ("collection_items"."sold_on" is not null and "collection_items"."sold_on" >= "collection_items"."bought_on" and "collection_items"."sale_price_cents" >= 0 and "collection_items"."selling_costs_cents" >= 0))
);
--> statement-breakpoint
CREATE TABLE "collection_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"uploaded_by_user_id" uuid,
	"file_name" varchar(160) NOT NULL,
	"content_type" varchar(40) NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_photos_item_sha_unique" UNIQUE("item_id","sha256")
);
--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_purchase_transaction_id_transactions_id_fk" FOREIGN KEY ("purchase_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_sale_transaction_id_transactions_id_fk" FOREIGN KEY ("sale_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_photos" ADD CONSTRAINT "collection_photos_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_photos" ADD CONSTRAINT "collection_photos_item_id_collection_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collection_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_photos" ADD CONSTRAINT "collection_photos_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_items_account_idx" ON "collection_items" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "collection_items_household_idx" ON "collection_items" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "collection_photos_item_idx" ON "collection_photos" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "collection_photos_household_idx" ON "collection_photos" USING btree ("household_id");