CREATE TABLE "security_price_history" (
	"ticker" text NOT NULL,
	"date" date NOT NULL,
	"close" numeric(18, 6) NOT NULL,
	CONSTRAINT "security_price_history_ticker_date_pk" PRIMARY KEY("ticker","date")
);
--> statement-breakpoint
ALTER TABLE "security_prices" ADD COLUMN "history_through" date;--> statement-breakpoint
ALTER TABLE "security_prices" ADD COLUMN "history_fetched_at" timestamp with time zone;