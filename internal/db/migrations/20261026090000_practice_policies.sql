-- What a practice decides once and the app then uses everywhere: how long a
-- client has to pay, what every invoice says about paying, the cancellation
-- policy, and the bank details themselves on every device.
--
-- 1. tenants gains invoice_due_days (NULL: invoices carry no due date unless
--    one is given), invoice_note (printed under "How to pay") and
--    cancellation_policy (printed on invoices and shown when a session is
--    cancelled). Issuing an invoice copies the note and the policy into its
--    payment instructions snapshot, so changing them later never changes what
--    a client was already told.
--
-- 2. payment_methods becomes a synced table, so the details a client pays to
--    can be read and corrected on a gym floor without signal. This puts
--    nothing new on a device: every issued invoice already carries a copy of
--    them in its snapshot. Archiving stays the way one is removed, and the
--    archived row is what tells the other devices.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE tenants
  ADD COLUMN invoice_due_days integer
    CHECK (invoice_due_days IS NULL OR invoice_due_days BETWEEN 0 AND 365),
  ADD COLUMN invoice_note text NOT NULL DEFAULT '' CHECK (length(invoice_note) <= 1000),
  ADD COLUMN cancellation_policy text NOT NULL DEFAULT '' CHECK (length(cancellation_policy) <= 2000);

COMMENT ON COLUMN tenants.invoice_due_days IS
  'Days from issue to due when an invoice names no due date. NULL: no due date.';
COMMENT ON COLUMN tenants.invoice_note IS
  'Printed under the payment details of every invoice issued from now on.';
COMMENT ON COLUMN tenants.cancellation_policy IS
  'The practice''s own words; printed on invoices issued from now on.';
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE payment_methods ADD COLUMN server_seq bigint NOT NULL DEFAULT nextval('sync_seq');
CREATE INDEX payment_methods_seq_idx ON payment_methods (tenant_id, server_seq);
CREATE TRIGGER payment_methods_bump_seq
  BEFORE INSERT OR UPDATE ON payment_methods FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TRIGGER IF EXISTS payment_methods_bump_seq ON payment_methods;
DROP INDEX IF EXISTS payment_methods_seq_idx;
ALTER TABLE payment_methods DROP COLUMN IF EXISTS server_seq;

ALTER TABLE tenants
  DROP COLUMN IF EXISTS cancellation_policy,
  DROP COLUMN IF EXISTS invoice_note,
  DROP COLUMN IF EXISTS invoice_due_days;
-- +goose StatementEnd
