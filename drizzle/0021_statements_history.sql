CREATE TABLE "reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"closing_date" date NOT NULL,
	"opening_balance_cents" bigint NOT NULL,
	"closing_balance_cents" bigint NOT NULL,
	"import_batch_id" uuid,
	"locked_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliations_account_closing_unique" UNIQUE("account_id","closing_date")
);
--> statement-breakpoint
CREATE TABLE "transaction_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" varchar(16) NOT NULL,
	"user_id" uuid,
	"field" varchar(16) NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"held" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "reconciliation_id" uuid;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliations" ADD CONSTRAINT "reconciliations_locked_by_user_id_users_id_fk" FOREIGN KEY ("locked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_changes" ADD CONSTRAINT "transaction_changes_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_changes" ADD CONSTRAINT "transaction_changes_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_changes" ADD CONSTRAINT "transaction_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reconciliations_household_idx" ON "reconciliations" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "transaction_changes_tx_idx" ON "transaction_changes" USING btree ("transaction_id","changed_at");--> statement-breakpoint
CREATE INDEX "transaction_changes_household_idx" ON "transaction_changes" USING btree ("household_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_reconciliation_id_reconciliations_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."reconciliations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_reconciliation_idx" ON "transactions" USING btree ("reconciliation_id");--> statement-breakpoint
-- A transaction in a locked statement keeps its amount, date and account and isn't deleted. Deleting a whole
-- account or restoring a household (deliberate) sets dm.lock = 'off' for its own database transaction.
CREATE FUNCTION "dm_transaction_lock_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('dm.lock', true), '') = 'off' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dm_locked: a transaction in a locked statement can''t be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents OR NEW.date IS DISTINCT FROM OLD.date OR NEW.account_id IS DISTINCT FROM OLD.account_id THEN
    RAISE EXCEPTION 'dm_locked: a transaction in a locked statement keeps its amount, date and account' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "transactions_lock_guard" BEFORE UPDATE OR DELETE ON "transactions"
FOR EACH ROW WHEN (OLD.reconciliation_id IS NOT NULL) EXECUTE FUNCTION "dm_transaction_lock_guard"();
--> statement-breakpoint
-- Who or what changed a transaction: dm.actor = '<kind>' or '<kind>:<user id>' for this database transaction
-- (`setActor` in src/lib/db/actor.ts); 'quiet' records nothing (a restore, an internal move). Unset: a person when the
-- update marks the row as edited by them (user_modified_at), else 'system'.
CREATE FUNCTION "dm_transaction_change_log"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a text := coalesce(current_setting('dm.actor', true), '');
  k text;
  u uuid;
BEGIN
  IF a = 'quiet' THEN RETURN NULL; END IF;
  IF a = '' THEN
    IF NEW.user_modified_at IS DISTINCT FROM OLD.user_modified_at AND NEW.user_modified_by IS NOT NULL THEN
      k := 'person';
      u := NEW.user_modified_by;
    ELSE
      k := 'system';
    END IF;
  ELSE
    k := left(split_part(a, ':', 1), 16);
    IF split_part(a, ':', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      u := split_part(a, ':', 2)::uuid;
    END IF;
  END IF;
  INSERT INTO transaction_changes (household_id, transaction_id, actor, user_id, field, old_value, new_value)
  SELECT NEW.household_id, NEW.id, k, u, f.field, f.o, f.n
  FROM (VALUES
    ('payee', to_jsonb(OLD.payee), to_jsonb(NEW.payee)),
    ('category', to_jsonb(OLD.category_id), to_jsonb(NEW.category_id)),
    ('amount', to_jsonb(OLD.amount_cents), to_jsonb(NEW.amount_cents)),
    ('date', to_jsonb(OLD.date), to_jsonb(NEW.date)),
    ('account', to_jsonb(OLD.account_id), to_jsonb(NEW.account_id)),
    ('status', to_jsonb(OLD.status), to_jsonb(NEW.status)),
    ('split', to_jsonb(OLD.is_split), to_jsonb(NEW.is_split)),
    ('transfer', to_jsonb(OLD.is_transfer), to_jsonb(NEW.is_transfer)),
    ('excluded', to_jsonb(OLD.is_excluded), to_jsonb(NEW.is_excluded)),
    ('notes', to_jsonb(OLD.notes), to_jsonb(NEW.notes)),
    ('tags', to_jsonb(OLD.tags), to_jsonb(NEW.tags)),
    ('lock',
      (SELECT to_jsonb(r.closing_date) FROM reconciliations r WHERE r.id = OLD.reconciliation_id),
      (SELECT to_jsonb(r.closing_date) FROM reconciliations r WHERE r.id = NEW.reconciliation_id))
  ) AS f(field, o, n)
  WHERE f.o IS DISTINCT FROM f.n;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "transactions_change_log" AFTER UPDATE ON "transactions"
FOR EACH ROW WHEN (
  OLD.payee IS DISTINCT FROM NEW.payee OR OLD.category_id IS DISTINCT FROM NEW.category_id
  OR OLD.amount_cents IS DISTINCT FROM NEW.amount_cents OR OLD.date IS DISTINCT FROM NEW.date
  OR OLD.account_id IS DISTINCT FROM NEW.account_id OR OLD.status IS DISTINCT FROM NEW.status
  OR OLD.is_split IS DISTINCT FROM NEW.is_split OR OLD.is_transfer IS DISTINCT FROM NEW.is_transfer
  OR OLD.is_excluded IS DISTINCT FROM NEW.is_excluded OR OLD.notes IS DISTINCT FROM NEW.notes
  OR OLD.tags IS DISTINCT FROM NEW.tags OR OLD.reconciliation_id IS DISTINCT FROM NEW.reconciliation_id
) EXECUTE FUNCTION "dm_transaction_change_log"();
