-- Coach notes and the injury log: what a trainer needs in front of them
-- before a client walks in, kept as records instead of one text field.
--
-- 1. client_notes is a timeline. clients.notes was a single field the app
--    overwrote, so last week's "left knee sore after lunges" vanished the
--    moment this week's note was typed. A note is now a row with the moment
--    it was written, a kind (a plain note, a check-in, a note about a
--    session), an optional link to the session or workout it is about, and a
--    pin for the few things that should stay on top. clients.notes stays, as
--    the client's standing background ("works nights, prefers mornings").
--
--    Notes are the trainer's own: a portal session never reads them, so the
--    policy admits only trainer sessions (current_client_id() IS NULL).
--
-- 2. client_injuries is the injury log. Each injury is structured: where
--    (body_area, side), how bad (severity 1 mild, 2 moderate, 3 severe),
--    where it stands (active, recovering, resolved), when it started and
--    ended, and what to avoid: whole movement patterns (the exercise
--    categories) and named exercises. That structure is what lets the logger
--    warn, offline, that today's Bulgarian split squat loads an injured knee.
--
--    These fields sync in plaintext (ADR 0007): session prep runs on a gym
--    floor without signal, so the device must hold them. ADR 0003's column
--    encryption stays where it is, on the emergency medical notes, which hold
--    diagnoses and history and never leave the server. The injury's
--    description is limited to a short coaching note for the same reason.
--
-- Both are last-write-wins (ADR 0004, the notes class) and soft deleted, with
-- server_seq and the bump trigger every synced table has.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE client_notes (
  id          uuid PRIMARY KEY,
  tenant_id   uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id   uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind        text        NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'check_in', 'session')),
  body        text        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
  pinned      boolean     NOT NULL DEFAULT false,
  session_id  uuid        REFERENCES sessions(id) ON DELETE SET NULL,
  workout_id  uuid        REFERENCES workout_sessions(id) ON DELETE SET NULL,
  author_id   uuid        REFERENCES users(id) ON DELETE SET NULL,
  -- When the trainer wrote it, from the device: a note typed offline on
  -- Monday and synced on Tuesday belongs on Monday in the timeline.
  noted_at    timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  server_seq  bigint      NOT NULL DEFAULT nextval('sync_seq')
);

CREATE INDEX client_notes_client_idx ON client_notes (tenant_id, client_id, noted_at DESC);
CREATE INDEX client_notes_seq_idx ON client_notes (tenant_id, server_seq);
CREATE INDEX client_notes_session_idx ON client_notes (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX client_notes_workout_idx ON client_notes (workout_id) WHERE workout_id IS NOT NULL;

CREATE TRIGGER client_notes_set_updated_at
  BEFORE UPDATE ON client_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER client_notes_bump_seq
  BEFORE INSERT OR UPDATE ON client_notes FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

ALTER TABLE client_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY client_notes_isolation ON client_notes
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);

COMMENT ON TABLE client_notes IS
  'The trainer''s timeline of notes on a client. Trainer-private: portal sessions never read it.';
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE client_injuries (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id          uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  body_area          text        NOT NULL CHECK (body_area IN (
                       'neck', 'shoulder', 'upper_back', 'lower_back', 'chest', 'elbow',
                       'wrist_hand', 'abdomen', 'hip', 'groin', 'hamstring', 'quadriceps',
                       'knee', 'calf', 'ankle_foot', 'other')),
  side               text        NOT NULL DEFAULT 'none' CHECK (side IN ('left', 'right', 'both', 'none')),
  title              text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description        text        NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  severity           smallint    NOT NULL DEFAULT 1 CHECK (severity BETWEEN 1 AND 3),
  status             text        NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'recovering', 'resolved')),
  -- Movement patterns to keep away from, as exercise categories. Text rather
  -- than exercise_category[] so a device can send them as plain strings; the
  -- check holds them to the categories that exist.
  avoid_categories   text[]      NOT NULL DEFAULT '{}' CHECK (avoid_categories <@ ARRAY[
                       'squat', 'hinge', 'lunge', 'horizontal_push', 'vertical_push',
                       'horizontal_pull', 'vertical_pull', 'carry', 'core', 'olympic',
                       'conditioning', 'mobility', 'other']::text[]),
  -- Named exercises to avoid on top of the patterns ("no overhead press, but
  -- landmine press is fine" is a pattern plus an exception the trainer makes
  -- by choosing exercises rather than categories).
  avoid_exercise_ids uuid[]      NOT NULL DEFAULT '{}',
  onset_on           date,
  resolved_on        date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  server_seq         bigint      NOT NULL DEFAULT nextval('sync_seq'),
  CHECK ((status = 'resolved') = (resolved_on IS NOT NULL)),
  CHECK (onset_on IS NULL OR resolved_on IS NULL OR resolved_on >= onset_on)
);

CREATE INDEX client_injuries_client_idx ON client_injuries (tenant_id, client_id, status);
CREATE INDEX client_injuries_seq_idx ON client_injuries (tenant_id, server_seq);

CREATE TRIGGER client_injuries_set_updated_at
  BEFORE UPDATE ON client_injuries FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER client_injuries_bump_seq
  BEFORE INSERT OR UPDATE ON client_injuries FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

ALTER TABLE client_injuries ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_injuries FORCE ROW LEVEL SECURITY;
CREATE POLICY client_injuries_isolation ON client_injuries
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);

COMMENT ON TABLE client_injuries IS
  'A client''s injuries and what to avoid because of them. Structured and synced (ADR 0007); diagnoses belong in the encrypted medical notes.';
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON client_notes, client_injuries TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS client_injuries;
DROP TABLE IF EXISTS client_notes;
-- +goose StatementEnd
