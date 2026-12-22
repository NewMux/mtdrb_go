-- The logger, corrected and annotated: sets that can be removed, exercises
-- that can be swapped, and a note on each exercise of a workout.
--
-- 1. set_logs.deleted_at. A set ticked by mistake could be overwritten but
--    never taken away, so it stayed in the client's history. It is soft
--    deleted, like everything a device mirrors, because a hard delete would
--    leave no row for a pull to carry to the other devices.
--
--    The natural key (workout, exercise, set index) now covers live sets
--    only. Removing set 3 and doing it again is a new set 3, under its own
--    id; the removed one stays removed even when a device that has not heard
--    sends a late correction to it under the old id.
--
-- 2. workout_exercises: what happened to one place in a workout, apart from
--    its sets. A busy gym swaps the leg press for the taken squat rack, and
--    the prescription (sets, reps, rest) carries over to it. The programme is
--    not edited, because that is still what was prescribed; the swap is a
--    fact about this one workout. The same row holds the exercise's note
--    ("left elbow flared, narrower grip next time").
--
--    slot_id is the prescription's id, or the exercise's own id when it was
--    added on the floor. It is deliberately not a foreign key: a swap queued
--    offline must still land when the programme was edited meanwhile, and
--    ON DELETE SET NULL would merge slots that are not the same.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE set_logs ADD COLUMN deleted_at timestamptz;

DROP INDEX set_logs_unique;
CREATE UNIQUE INDEX set_logs_unique ON set_logs (workout_session_id, exercise_id, set_index)
  WHERE deleted_at IS NULL;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE workout_exercises (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workout_session_id       uuid        NOT NULL REFERENCES workout_sessions(id) ON DELETE CASCADE,
  slot_id                  uuid        NOT NULL,
  -- What is performed in the slot. Exercises are archived, never deleted; the
  -- cascade is for a purged practice, whose rows all go.
  exercise_id              uuid        NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  -- What was prescribed, while the slot is swapped. Null when it is not.
  swapped_from_exercise_id uuid        REFERENCES exercises(id) ON DELETE SET NULL,
  notes                    text        NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  server_seq               bigint      NOT NULL DEFAULT nextval('sync_seq'),
  CHECK (swapped_from_exercise_id IS NULL OR swapped_from_exercise_id <> exercise_id)
);

CREATE UNIQUE INDEX workout_exercises_slot ON workout_exercises (workout_session_id, slot_id);
CREATE INDEX workout_exercises_seq_idx ON workout_exercises (tenant_id, server_seq);
CREATE INDEX workout_exercises_exercise_idx ON workout_exercises (exercise_id);
CREATE INDEX workout_exercises_swapped_idx ON workout_exercises (swapped_from_exercise_id)
  WHERE swapped_from_exercise_id IS NOT NULL;

CREATE TRIGGER workout_exercises_set_updated_at
  BEFORE UPDATE ON workout_exercises FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER workout_exercises_bump_seq
  BEFORE INSERT OR UPDATE ON workout_exercises FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

ALTER TABLE workout_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_exercises FORCE ROW LEVEL SECURITY;
-- Part of the workout record like its sets, so a portal client reaches the
-- rows of their own workouts and no others.
CREATE POLICY workout_exercises_isolation ON workout_exercises
  USING (tenant_id = current_tenant_id()
         AND (current_client_id() IS NULL OR EXISTS (
              SELECT 1 FROM workout_sessions ws
               WHERE ws.id = workout_exercises.workout_session_id
                 AND ws.client_id = current_client_id())))
  WITH CHECK (tenant_id = current_tenant_id()
              AND (current_client_id() IS NULL OR EXISTS (
                   SELECT 1 FROM workout_sessions ws
                    WHERE ws.id = workout_exercises.workout_session_id
                      AND ws.client_id = current_client_id())));

COMMENT ON TABLE workout_exercises IS
  'One place in a logged workout: the exercise performed there when it was swapped, and its note.';
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON workout_exercises TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS workout_exercises;

-- The full index cannot hold a removed set beside its replacement, and
-- without the column a removed set would come back to life.
DROP INDEX set_logs_unique;
DELETE FROM set_logs WHERE deleted_at IS NOT NULL;
ALTER TABLE set_logs DROP COLUMN deleted_at;
CREATE UNIQUE INDEX set_logs_unique ON set_logs (workout_session_id, exercise_id, set_index);
-- +goose StatementEnd
