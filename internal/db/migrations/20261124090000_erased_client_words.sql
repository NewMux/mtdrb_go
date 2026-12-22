-- Two corrections to erasing a client (20261123090000).
--
-- 1. The books stay open after an erasure: a payment can still be taken for
--    an invoice, a session that took place can still be marked, and an unpaid
--    invoice can still be voided. A phone that was offline during the erasure
--    pushes before it pulls, so what it sends still carries the words typed
--    beside them ("from Dana's mother"), and those put the person back. The
--    fact is kept and the words are dropped, as the erasure itself did.
--
-- 2. refuse_erased_client() took the client's row FOR SHARE, which also blocks
--    an ordinary edit of the client. A push is one transaction, so two phones
--    each sending a note and then an edit of the same client could deadlock,
--    and the loser's whole batch failed. FOR KEY SHARE, what a foreign key
--    takes, still waits for an erasure (which locks FOR UPDATE) and for
--    nothing else.

-- +goose Up
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION refuse_erased_client() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  erased timestamptz;
BEGIN
  IF NEW.client_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT erased_at INTO erased FROM clients WHERE id = NEW.client_id FOR KEY SHARE;
  IF erased IS NOT NULL THEN
    RAISE EXCEPTION 'client % has been erased', NEW.client_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION drop_erased_client_words() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  erased timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT erased_at INTO erased FROM clients WHERE id = NEW.client_id FOR KEY SHARE;
  ELSE
    -- No lock: the erasure and this update meet on the row itself.
    SELECT erased_at INTO erased FROM clients WHERE id = NEW.client_id;
  END IF;
  IF erased IS NULL THEN
    RETURN NEW;
  END IF;
  NEW.notes := '';
  IF TG_TABLE_NAME = 'payments' THEN
    NEW.reference := '';
  ELSIF TG_TABLE_NAME = 'invoices' THEN
    -- Nested, because a table without the column cannot even be asked.
    IF NEW.void_reason IS NOT NULL THEN
      NEW.void_reason := '';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payments_drop_erased_words BEFORE INSERT OR UPDATE ON payments
  FOR EACH ROW WHEN (NEW.notes <> '' OR NEW.reference <> '') EXECUTE FUNCTION drop_erased_client_words();
CREATE TRIGGER session_attendees_drop_erased_words BEFORE UPDATE ON session_attendees
  FOR EACH ROW WHEN (NEW.notes <> '') EXECUTE FUNCTION drop_erased_client_words();
CREATE TRIGGER invoices_drop_erased_words BEFORE UPDATE ON invoices
  FOR EACH ROW WHEN (NEW.notes <> '' OR NEW.void_reason <> '') EXECUTE FUNCTION drop_erased_client_words();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT EXECUTE ON FUNCTION drop_erased_client_words() TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TRIGGER invoices_drop_erased_words ON invoices;
DROP TRIGGER session_attendees_drop_erased_words ON session_attendees;
DROP TRIGGER payments_drop_erased_words ON payments;
DROP FUNCTION drop_erased_client_words();
CREATE OR REPLACE FUNCTION refuse_erased_client() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  erased timestamptz;
BEGIN
  IF NEW.client_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT erased_at INTO erased FROM clients WHERE id = NEW.client_id FOR SHARE;
  IF erased IS NOT NULL THEN
    RAISE EXCEPTION 'client % has been erased', NEW.client_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
-- +goose StatementEnd
