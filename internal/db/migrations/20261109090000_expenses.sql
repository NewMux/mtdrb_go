-- Expenses, and the categories a trainer files them under.
--
-- 1. expenses. The posting rule and the 5xxx accounts have existed since the
--    first migration (ledger.PostExpense); this is the record a trainer sees
--    behind each posting: who was paid, how, and the receipt. Like a payment
--    it is append-only: a wrong amount is voided, which posts a reversing
--    entry, and entered again. Only the void, the receipt and the free text
--    around it may change.
--
-- 2. accounts gain a sync sequence. A category *is* an expense account, not a
--    row beside one, so the profit and loss and the category picker can never
--    disagree. The picker works offline, so expense accounts travel to the
--    device like everything else it mirrors.
--
-- 3. The chart of accounts is the trainer's alone. Its policy compared only
--    the tenant, which was harmless while no route a portal client can reach
--    read it; a sync pull is such a route.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE accounts ADD COLUMN server_seq bigint NOT NULL DEFAULT nextval('sync_seq');
CREATE INDEX accounts_seq_idx ON accounts (tenant_id, server_seq);
CREATE TRIGGER accounts_bump_seq
  BEFORE INSERT OR UPDATE ON accounts FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

-- One name, one category: two "Rent" accounts would split a cost in half.
CREATE UNIQUE INDEX accounts_expense_name_key ON accounts (tenant_id, lower(btrim(name)))
  WHERE type = 'expense' AND archived_at IS NULL;

DROP POLICY accounts_isolation ON accounts;
CREATE POLICY accounts_isolation ON accounts
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE expenses (
  id               uuid PRIMARY KEY,
  tenant_id        uuid               NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  spent_on         date               NOT NULL,
  amount_minor     bigint             NOT NULL CHECK (amount_minor > 0),
  currency         char(3)            NOT NULL,
  -- The slug of the expense account it was posted to.
  category         text               NOT NULL,
  instrument       payment_instrument NOT NULL,
  vendor           text               NOT NULL DEFAULT '' CHECK (length(vendor) <= 200),
  notes            text               NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  receipt_media_id uuid REFERENCES media_objects(id) ON DELETE SET NULL,
  journal_entry_id uuid               NOT NULL REFERENCES journal_entries(id),
  voided_at        timestamptz,
  void_reason      text               NOT NULL DEFAULT '' CHECK (length(void_reason) <= 500),
  void_entry_id    uuid REFERENCES journal_entries(id),
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz        NOT NULL DEFAULT now(),
  updated_at       timestamptz        NOT NULL DEFAULT now(),
  server_seq       bigint             NOT NULL DEFAULT nextval('sync_seq'),
  -- A void without its reversing entry would leave the books counting it.
  CHECK ((voided_at IS NULL) = (void_entry_id IS NULL))
);

CREATE INDEX expenses_spent_idx ON expenses (tenant_id, spent_on DESC);
CREATE INDEX expenses_seq_idx ON expenses (tenant_id, server_seq);
CREATE INDEX expenses_receipt_idx ON expenses (receipt_media_id) WHERE receipt_media_id IS NOT NULL;

CREATE TRIGGER expenses_set_updated_at
  BEFORE UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER expenses_bump_seq
  BEFORE INSERT OR UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION forbid_expense_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF purging(OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'expenses are immutable; void it instead'
      USING ERRCODE = 'check_violation';
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.spent_on, NEW.amount_minor, NEW.currency,
      NEW.category, NEW.instrument, NEW.journal_entry_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.spent_on, OLD.amount_minor, OLD.currency,
      OLD.category, OLD.instrument, OLD.journal_entry_id)
  THEN
    RAISE EXCEPTION 'expenses are immutable; void it instead'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL AND
     (NEW.voided_at, NEW.void_entry_id) IS DISTINCT FROM (OLD.voided_at, OLD.void_entry_id)
  THEN
    RAISE EXCEPTION 'expense % has already been voided', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER expenses_immutable
  BEFORE UPDATE OR DELETE ON expenses FOR EACH ROW EXECUTE FUNCTION forbid_expense_mutation();
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses FORCE ROW LEVEL SECURITY;
-- What the practice spends is never a client's to see.
CREATE POLICY expenses_isolation ON expenses
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);

COMMENT ON TABLE expenses IS
  'Money the practice spent, each posted to its expense account. Append-only: a mistake is voided, never edited.';
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON expenses TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS expenses;
DROP FUNCTION IF EXISTS forbid_expense_mutation();

DROP POLICY accounts_isolation ON accounts;
CREATE POLICY accounts_isolation ON accounts
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

DROP INDEX accounts_expense_name_key;
DROP TRIGGER accounts_bump_seq ON accounts;
DROP INDEX accounts_seq_idx;
ALTER TABLE accounts DROP COLUMN server_seq;
-- +goose StatementEnd
