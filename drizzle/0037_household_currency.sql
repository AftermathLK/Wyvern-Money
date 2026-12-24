-- An account kept by hand is in its household's currency. It was always saved as US dollars, so in a household that counts in
-- another currency it would now be left out of every total. Its transactions and holdings go with it.
UPDATE "transactions" AS t SET "currency" = h."base_currency" FROM "accounts" AS a, "households" AS h
WHERE a."id" = t."account_id" AND h."id" = a."household_id" AND a."provider" = 'manual' AND h."base_currency" <> 'USD' AND t."currency" = 'USD';--> statement-breakpoint
UPDATE "holdings" AS p SET "currency" = h."base_currency" FROM "accounts" AS a, "households" AS h
WHERE a."id" = p."account_id" AND h."id" = a."household_id" AND a."provider" = 'manual' AND h."base_currency" <> 'USD' AND p."currency" = 'USD';--> statement-breakpoint
UPDATE "accounts" AS a SET "currency" = h."base_currency" FROM "households" AS h
WHERE h."id" = a."household_id" AND a."provider" = 'manual' AND h."base_currency" <> 'USD' AND a."currency" = 'USD';
