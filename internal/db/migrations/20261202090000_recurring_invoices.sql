-- Repeating invoices.
--
-- Most coaching is sold by the month: the same client, the same price, the
-- same day. A recurring invoice is that arrangement. On the morning it falls
-- due the worker writes the draft (or issues it, when the trainer asked for
-- that), which is the only place an invoice can be made with nobody watching.
--
-- The lines are kept here and not as a link to an offer: a new price in the
-- catalogue is for new clients, and must not change what this one agreed to.
--
-- next_run_on is the whole schedule's state. It moves in the same transaction
-- that writes the invoice, so a crash repeats neither the run nor its number.
-- NULL means there are no more to come. problem says, in a code the app has
-- words for, why the last due date did not go as planned.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE recurring_invoices (
  id                uuid PRIMARY KEY,
  tenant_id         uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id         uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  currency          char(3)     NOT NULL,
  lines             jsonb       NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0),
  notes             text        NOT NULL DEFAULT '',
  cadence           text        NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  every             integer     NOT NULL DEFAULT 1 CHECK (every BETWEEN 1 AND 12),
  starts_on         date        NOT NULL,
  ends_on           date,
  next_run_on       date,
  last_run_on       date,
  auto_issue        boolean     NOT NULL DEFAULT false,
  due_days          integer     CHECK (due_days BETWEEN 0 AND 365),
  payment_method_id uuid        REFERENCES payment_methods(id) ON DELETE SET NULL,
  paused_at         timestamptz,
  problem           text        CHECK (problem IN ('client_inactive', 'plan_lapsed', 'left_as_draft')),
  created_by        uuid        REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  server_seq        bigint      NOT NULL DEFAULT nextval('sync_seq'),
  CONSTRAINT recurring_invoices_ends_after_start CHECK (ends_on >= starts_on)
);
CREATE INDEX recurring_invoices_due_idx ON recurring_invoices (tenant_id, next_run_on)
  WHERE deleted_at IS NULL AND paused_at IS NULL;
CREATE INDEX recurring_invoices_client_idx ON recurring_invoices (tenant_id, client_id);
CREATE INDEX recurring_invoices_seq_idx ON recurring_invoices (tenant_id, server_seq);
CREATE TRIGGER recurring_invoices_set_updated_at
  BEFORE UPDATE ON recurring_invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER recurring_invoices_bump_seq
  BEFORE INSERT OR UPDATE ON recurring_invoices FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
CREATE TRIGGER recurring_invoices_refuse_erased
  BEFORE INSERT ON recurring_invoices FOR EACH ROW EXECUTE FUNCTION refuse_erased_client();

ALTER TABLE recurring_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE recurring_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY recurring_invoices_isolation ON recurring_invoices
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);
CREATE POLICY definer_access ON recurring_invoices TO coachpulse_definer USING (true) WITH CHECK (true);

-- Which arrangement an invoice came from, so a draft nobody typed can say so.
ALTER TABLE invoices ADD COLUMN recurring_invoice_id uuid REFERENCES recurring_invoices(id) ON DELETE SET NULL;
CREATE INDEX invoices_recurring_idx ON invoices (recurring_invoice_id) WHERE recurring_invoice_id IS NOT NULL;

COMMENT ON TABLE recurring_invoices IS
  'An invoice that repeats. The worker drafts or issues it on next_run_on (internal/billing/recurring.go).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON recurring_invoices TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE invoices DROP COLUMN recurring_invoice_id;
DROP TABLE recurring_invoices;
-- +goose StatementEnd
