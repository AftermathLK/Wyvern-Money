-- A split's parts belong to its transaction: when they change, the transaction's version moves too, so an edit
-- dialog that showed other parts is refused. (A rule run again with other shares changes only the parts.)
-- The version trigger now also counts an update made while `dm.parts_changed` is on; only the trigger below sets it.
CREATE OR REPLACE FUNCTION "dm_transaction_version"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stamp timestamptz := NEW.updated_at;
BEGIN
  NEW.version := OLD.version;
  NEW.updated_at := OLD.updated_at;
  IF NEW IS DISTINCT FROM OLD OR coalesce(current_setting('dm.parts_changed', true), '') = 'on' THEN
    NEW.version := OLD.version + 1;
  END IF;
  NEW.updated_at := stamp;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Once per statement on transaction_splits: the transactions whose parts were added, changed or removed. A parent
-- already deleted (parts removed by its cascade) matches nothing. Settings made inside a failed savepoint roll back.
-- The parents are locked in id order first, the order the app's own row locks use (`lockTransactionRows`), so a
-- statement touching several parents never waits in a circle with another writer. The lock is the one the UPDATE
-- takes anyway (NO KEY UPDATE), so rows that only reference a parent (receipts, history) are never held up by it.
CREATE FUNCTION "dm_split_parts_version"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT transaction_id) INTO ids FROM new_parts;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT transaction_id) INTO ids FROM old_parts;
  ELSE
    SELECT array_agg(DISTINCT p.id) INTO ids
    FROM (SELECT transaction_id AS id FROM new_parts UNION SELECT transaction_id FROM old_parts) p;
  END IF;
  IF ids IS NULL THEN RETURN NULL; END IF;
  PERFORM 1 FROM transactions t WHERE t.id = ANY (ids) ORDER BY t.id FOR NO KEY UPDATE;
  PERFORM set_config('dm.parts_changed', 'on', true);
  UPDATE transactions t SET updated_at = t.updated_at WHERE t.id = ANY (ids);
  PERFORM set_config('dm.parts_changed', 'off', true);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "transaction_splits_version_insert" AFTER INSERT ON "transaction_splits"
REFERENCING NEW TABLE AS new_parts FOR EACH STATEMENT EXECUTE FUNCTION "dm_split_parts_version"();
--> statement-breakpoint
CREATE TRIGGER "transaction_splits_version_update" AFTER UPDATE ON "transaction_splits"
REFERENCING OLD TABLE AS old_parts NEW TABLE AS new_parts FOR EACH STATEMENT EXECUTE FUNCTION "dm_split_parts_version"();
--> statement-breakpoint
CREATE TRIGGER "transaction_splits_version_delete" AFTER DELETE ON "transaction_splits"
REFERENCING OLD TABLE AS old_parts FOR EACH STATEMENT EXECUTE FUNCTION "dm_split_parts_version"();
