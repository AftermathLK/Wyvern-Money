ALTER TABLE "transactions" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- A row's version goes up by one whenever an update changes anything but updated_at, and the app can't set
-- it: an edit dialog sends back the version it showed, and a change made meanwhile is refused.
CREATE FUNCTION "dm_transaction_version"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stamp timestamptz := NEW.updated_at;
BEGIN
  NEW.version := OLD.version;
  NEW.updated_at := OLD.updated_at;
  IF NEW IS DISTINCT FROM OLD THEN
    NEW.version := OLD.version + 1;
  END IF;
  NEW.updated_at := stamp;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "transactions_version" BEFORE UPDATE ON "transactions"
FOR EACH ROW EXECUTE FUNCTION "dm_transaction_version"();
