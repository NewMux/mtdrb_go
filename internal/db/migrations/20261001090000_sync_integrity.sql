-- Three sync defects, fixed where they live: in the database.
--
-- 1. A replayed operation is applied once. The outbox resends a batch whose
--    acknowledgement was lost, and a payment.record replayed that way used to
--    record the payment a second time (ADR 0004: "replaying an outbox batch
--    three times produces exactly one journal entry"). sync_applied_ops
--    remembers each operation the server applied, by the id the device
--    minted, together with the result it returned; a replay gets that result
--    back instead of being applied again. Operations the server refused are
--    not remembered, so the trainer can retry them once they have fixed the
--    cause.
--
-- 2. Payments and PAR-Q responses move past a device's cursor when they
--    change. Both took server_seq only as an insert default, so reversing a
--    payment (which sets reversed_by on the original) or recording a medical
--    clearance never reached a device that had already pulled the row.
--
-- 3. The cursor cannot skip a row committed out of order. server_seq is
--    taken when a row is written, not when its transaction commits, so a pull
--    could see seq 101 from a short transaction, advance its cursor to 101,
--    and never deliver seq 100 from a long one (a 200-operation push, a
--    worker run) that committed a moment later. Every transaction that writes
--    a synced row now takes a shared advisory lock keyed by a sequence number
--    it reserves BEFORE it numbers any row, and holds it until it ends. A
--    pull reads the sequence's high-water mark, then the lowest key still
--    locked, and reads nothing at or above that key: every row below it
--    belongs to a transaction that has already finished. See sync.watermark.
--
--    The key carries the tag 0x5359 ("SY") in its top 16 bits, so the pull
--    can tell these locks from any other advisory lock on the database (the
--    worker's leader lock among them). Sequence values stay far below 2^48.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE sync_applied_ops (
  tenant_id  uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- The operation id the device minted. Keyed with the tenant, because an id
  -- a device chose cannot be trusted to be unique across practices.
  op_id      uuid        NOT NULL,
  op_type    text        NOT NULL,
  -- What the server answered the first time, returned verbatim on a replay:
  -- json, not jsonb, so the text (key order included) is kept exactly.
  result     json,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, op_id)
);
CREATE INDEX sync_applied_ops_created_idx ON sync_applied_ops (created_at);

ALTER TABLE sync_applied_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_applied_ops FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_applied_ops_isolation ON sync_applied_ops
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

COMMENT ON TABLE sync_applied_ops IS
  'Sync push operations already applied, with their result, so a replayed outbox batch is answered rather than applied twice.';
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE payments ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE TRIGGER payments_bump_seq
  BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
CREATE TRIGGER payments_set_updated_at
  BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE parq_responses ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX parq_responses_seq_idx ON parq_responses (tenant_id, server_seq);
CREATE TRIGGER parq_responses_bump_seq
  BEFORE INSERT OR UPDATE ON parq_responses FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
CREATE TRIGGER parq_responses_set_updated_at
  BEFORE UPDATE ON parq_responses FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- +goose StatementEnd

-- +goose StatementBegin
-- The first synced write in a transaction reserves a sequence number and
-- holds a shared advisory lock on it until the transaction ends; every row
-- the transaction numbers afterwards is higher than the reservation. The
-- transaction-local setting records that the lock is held. A savepoint that
-- rolls back releases both together, so the next write takes them again.
CREATE OR REPLACE FUNCTION bump_sync_seq() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF coalesce(current_setting('coachpulse.sync_writer', true), '') = '' THEN
    PERFORM pg_advisory_xact_lock_shared(
      x'5359000000000000'::bigint | nextval('sync_seq'));
    PERFORM set_config('coachpulse.sync_writer', 'on', true);
  END IF;
  NEW.server_seq := nextval('sync_seq');
  RETURN NEW;
END;
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION bump_sync_seq() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.server_seq := nextval('sync_seq');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS parq_responses_set_updated_at ON parq_responses;
DROP TRIGGER IF EXISTS parq_responses_bump_seq ON parq_responses;
DROP INDEX IF EXISTS parq_responses_seq_idx;
ALTER TABLE parq_responses DROP COLUMN IF EXISTS updated_at;

DROP TRIGGER IF EXISTS payments_set_updated_at ON payments;
DROP TRIGGER IF EXISTS payments_bump_seq ON payments;
ALTER TABLE payments DROP COLUMN IF EXISTS updated_at;

DROP TABLE IF EXISTS sync_applied_ops;
-- +goose StatementEnd
