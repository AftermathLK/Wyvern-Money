CREATE TABLE "security_dividends" (
	"ticker" text NOT NULL,
	"ex_date" date NOT NULL,
	"amount" numeric(18, 6) NOT NULL,
	CONSTRAINT "security_dividends_ticker_ex_date_pk" PRIMARY KEY("ticker","ex_date")
);
