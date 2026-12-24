-- Family merchant memory is visible to every member. Entries learned only from personal accounts
-- revealed which merchants appear on someone's private accounts: move each such entry to the
-- personal memory of every account owner it came from, then drop the family copy.
WITH private_only AS (
  SELECT m.id
  FROM merchant_memory m
  JOIN transactions t ON t.household_id = m.household_id AND t.merchant_key = m.merchant_key
  JOIN accounts a ON a.id = t.account_id
  WHERE m.owner_user_id IS NULL
  GROUP BY m.id
  HAVING bool_and(a.visibility = 'personal')
)
INSERT INTO merchant_memory (household_id, owner_user_id, merchant_key, clean_payee, category_id, confidence, is_confirmed, source, last_applied_at)
SELECT DISTINCT m.household_id, a.created_by_user_id, m.merchant_key, m.clean_payee, m.category_id, m.confidence, m.is_confirmed, m.source, m.last_applied_at
FROM merchant_memory m
JOIN private_only p ON p.id = m.id
JOIN transactions t ON t.household_id = m.household_id AND t.merchant_key = m.merchant_key
JOIN accounts a ON a.id = t.account_id
ON CONFLICT ON CONSTRAINT merchant_memory_scope_key_unique DO NOTHING;
--> statement-breakpoint
DELETE FROM merchant_memory
WHERE id IN (
  SELECT m.id
  FROM merchant_memory m
  JOIN transactions t ON t.household_id = m.household_id AND t.merchant_key = m.merchant_key
  JOIN accounts a ON a.id = t.account_id
  WHERE m.owner_user_id IS NULL
  GROUP BY m.id
  HAVING bool_and(a.visibility = 'personal')
);
