-- Progress photos, the practice's logo, and erasing a client on request.
--
-- 1. progress_photos. media_objects already describes the file; this says what
--    the picture is of (front, side or back) and the day it was taken, which
--    is what a comparison is made from, and it carries a sync sequence so every
--    device of the practice knows which photos exist. The picture itself never
--    syncs: a device asks for a short-lived address when it shows one.
--
--    Photos of a body are the practice's working record and stay inside it. No
--    share page carries them, and a portal session sees neither these rows nor
--    the files behind them, only what that client uploaded themselves.
--
-- 2. tenants.logo_media_id: the logo printed on shared invoices.
--
-- 3. clients.erased_at. A client can ask to be forgotten, but the invoices,
--    payments and credits behind the books cannot go without breaking them. So
--    the row stays with nothing in it that identifies anyone, everything else
--    about the person is deleted (internal/erasure), and this mark tells every
--    device to delete its copy too.
--
--    An erased client is also closed to new records. A phone that was offline
--    during the erasure may still send a weigh-in or a note, and it must not
--    put the person back. The guard answers like a foreign key to a client who
--    is not there, which every insert path already reports as "client not
--    found".

-- +goose Up
-- +goose StatementBegin
ALTER TYPE media_kind ADD VALUE IF NOT EXISTS 'logo';
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE progress_photos (
  id         uuid PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id  uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  media_id   uuid        NOT NULL UNIQUE REFERENCES media_objects(id) ON DELETE CASCADE,
  pose       text        NOT NULL CHECK (pose IN ('front', 'side', 'back')),
  taken_on   date        NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  server_seq bigint      NOT NULL DEFAULT nextval('sync_seq')
);
CREATE INDEX progress_photos_client_idx ON progress_photos (tenant_id, client_id, pose, taken_on);
CREATE INDEX progress_photos_seq_idx ON progress_photos (tenant_id, server_seq);
CREATE TRIGGER progress_photos_set_updated_at
  BEFORE UPDATE ON progress_photos FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER progress_photos_bump_seq
  BEFORE INSERT OR UPDATE ON progress_photos FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

ALTER TABLE progress_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY progress_photos_isolation ON progress_photos
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);
CREATE POLICY definer_access ON progress_photos TO coachpulse_definer USING (true) WITH CHECK (true);

-- Narrows the existing policy rather than replacing it. A portal upload has no
-- uploaded_by, because the uploader is a client and not a user.
CREATE POLICY media_objects_photos_private ON media_objects AS RESTRICTIVE
  USING (current_client_id() IS NULL OR kind <> 'progress_photo' OR uploaded_by IS NULL);

COMMENT ON TABLE progress_photos IS
  'What a progress photo shows and when it was taken; the file is its media_objects row. Private to the practice.';

ALTER TABLE tenants ADD COLUMN logo_media_id uuid REFERENCES media_objects(id) ON DELETE SET NULL;
ALTER TABLE clients ADD COLUMN erased_at timestamptz;
-- +goose StatementEnd

-- +goose StatementBegin
-- FOR SHARE waits for an erasure in progress, and an erasure waits for an
-- insert in progress, so neither can slip past the other.
CREATE FUNCTION refuse_erased_client() RETURNS trigger LANGUAGE plpgsql AS $$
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

-- +goose StatementBegin
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_tags', 'media_objects', 'parq_responses', 'waiver_signatures',
    'biometric_entries', 'progress_photos', 'client_goals', 'client_notes', 'client_injuries',
    'program_assignments', 'workout_sessions', 'share_links', 'session_attendees', 'packages', 'invoices']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION refuse_erased_client()',
                   t || '_refuse_erased', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON progress_photos TO coachpulse_app;
    GRANT EXECUTE ON FUNCTION refuse_erased_client() TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- The 'logo' value stays: Postgres cannot drop one from an enum, nothing
-- before this migration writes it, and going up again skips it.
-- +goose StatementBegin
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tgname, tgrelid::regclass AS tbl FROM pg_trigger
            WHERE tgfoid = 'refuse_erased_client'::regproc
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.tbl);
  END LOOP;
END
$$;
DROP FUNCTION refuse_erased_client();
ALTER TABLE clients DROP COLUMN erased_at;
ALTER TABLE tenants DROP COLUMN logo_media_id;
DROP POLICY media_objects_photos_private ON media_objects;
DROP TABLE progress_photos;
-- +goose StatementEnd
