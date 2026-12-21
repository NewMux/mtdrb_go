-- Client goals: what a client is working towards, as a record rather than a
-- line in the coach notes.
--
-- A goal is a target on one measure: body weight, body fat, a lift's
-- estimated one-rep max, sessions a week, a circumference, a time over a
-- distance, or something the trainer names themselves. Values are integers in
-- the measure's own unit, the same units biometric_entries and set_logs use,
-- so progress compares like with like without converting:
--
--   body_weight        grams
--   body_fat           basis points (1550 is 15.50%), as biometric_entries
--   lift_1rm           grams of estimated one-rep max
--   sessions_per_week  sessions
--   circumference      millimetres, at `site`
--   distance_time      seconds to cover `distance_metres`
--   custom             whole numbers of `custom_unit`
--
-- Progress is never stored: it is worked out on read from the measurements,
-- the lifting log and attendance, like a balance or an overdue invoice. The
-- one exception is a measure nothing else in the system records (a run time,
-- a custom target): for those the trainer enters the latest value on the goal
-- itself, as current_value on current_on.
--
-- Edits are last-write-wins (ADR 0004, the "notes" class): a goal is a plan,
-- recoverable in a way money is not.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE client_goals (
  id              uuid PRIMARY KEY,
  tenant_id       uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id       uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind            text        NOT NULL CHECK (kind IN (
                    'lose_weight', 'gain_muscle', 'get_stronger', 'endurance', 'mobility',
                    'rehab', 'general_health', 'sport_performance', 'custom')),
  metric          text        NOT NULL CHECK (metric IN (
                    'body_weight', 'body_fat', 'lift_1rm', 'sessions_per_week',
                    'circumference', 'distance_time', 'custom')),
  -- Which way is better. Stored rather than inferred, because a goal set
  -- before the first weigh-in has a target but no starting point to compare.
  direction       text        NOT NULL CHECK (direction IN ('increase', 'decrease')),
  title           text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  -- The lift, for a lift_1rm goal.
  exercise_id     uuid        REFERENCES exercises(id) ON DELETE SET NULL,
  -- The circumference site (waist, hips, arm...), keyed as biometric_entries.
  site            text,
  -- The distance a distance_time goal is timed over.
  distance_metres integer     CHECK (distance_metres IS NULL OR distance_metres > 0),
  custom_unit     text        NOT NULL DEFAULT '',
  baseline_value  bigint,
  target_value    bigint,
  current_value   bigint,
  current_on      date,
  starts_on       date        NOT NULL,
  target_date     date,
  status          text        NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'achieved', 'abandoned')),
  achieved_at     timestamptz,
  notes           text        NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  server_seq      bigint      NOT NULL DEFAULT nextval('sync_seq'),
  CHECK (target_date IS NULL OR target_date >= starts_on),
  -- A lift goal needs its lift, but that is checked when the goal is saved,
  -- not here: an exercise deleted out from under a goal nulls the reference,
  -- and the goal should survive, unmeasured, rather than block the delete.
  CHECK (metric <> 'circumference' OR site IS NOT NULL),
  CHECK (metric <> 'distance_time' OR distance_metres IS NOT NULL),
  CHECK ((status = 'achieved') = (achieved_at IS NOT NULL))
);

CREATE INDEX client_goals_client_idx ON client_goals (tenant_id, client_id, status);
CREATE INDEX client_goals_seq_idx ON client_goals (tenant_id, server_seq);
CREATE INDEX client_goals_exercise_idx ON client_goals (exercise_id) WHERE exercise_id IS NOT NULL;

CREATE TRIGGER client_goals_set_updated_at
  BEFORE UPDATE ON client_goals FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER client_goals_bump_seq
  BEFORE INSERT OR UPDATE ON client_goals FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();

ALTER TABLE client_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_goals FORCE ROW LEVEL SECURITY;
CREATE POLICY client_goals_isolation ON client_goals
  USING (tenant_id = current_tenant_id()
         AND (current_client_id() IS NULL OR client_id = current_client_id()))
  WITH CHECK (tenant_id = current_tenant_id());

COMMENT ON TABLE client_goals IS
  'What a client is working towards: a target on one measure, with a deadline. Progress is derived on read.';
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON client_goals TO coachpulse_app;
  END IF;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS client_goals;
-- +goose StatementEnd
