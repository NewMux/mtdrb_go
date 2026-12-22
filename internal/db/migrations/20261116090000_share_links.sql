-- Share links: a workout recap and a monthly progress report a trainer can
-- send to a client who has no account.
--
-- An invoice link shows the live invoice, because what is owed changes. These
-- show a snapshot instead: the recap or report exactly as it was when the
-- trainer looked it over and sent it. A note typed on the workout next week,
-- or a weigh-in the client asked to keep quiet, must not appear on a page
-- already in someone's WhatsApp.
--
-- The token follows the invoice link's rules: 32 random bytes of which only
-- the hash is stored, revocable, never listed again after it is made.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE share_links (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  client_id          uuid        NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind               text        NOT NULL CHECK (kind IN ('workout', 'progress_report')),
  workout_session_id uuid REFERENCES workout_sessions(id) ON DELETE CASCADE,
  -- The first of the month a report covers.
  period_start       date CHECK (period_start = date_trunc('month', period_start)::date),
  token_hash         bytea       NOT NULL UNIQUE,
  -- What the page shows, and nothing else about the client. Emptied when the
  -- link is revoked: a page nobody may open has no reason to keep a copy.
  payload            jsonb       NOT NULL,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at         timestamptz,
  CHECK ((kind = 'workout') = (workout_session_id IS NOT NULL)),
  CHECK ((kind = 'progress_report') = (period_start IS NOT NULL))
);

-- One link that works per workout, and per client and month. Sending again
-- replaces it, so there is never an older copy still open somewhere.
CREATE UNIQUE INDEX share_links_live_workout_key ON share_links (workout_session_id)
  WHERE revoked_at IS NULL AND kind = 'workout';
CREATE UNIQUE INDEX share_links_live_report_key ON share_links (client_id, period_start)
  WHERE revoked_at IS NULL AND kind = 'progress_report';
CREATE INDEX share_links_client_idx ON share_links (tenant_id, client_id, created_at DESC);
CREATE INDEX share_links_workout_idx ON share_links (workout_session_id) WHERE workout_session_id IS NOT NULL;

ALTER TABLE share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE share_links FORCE ROW LEVEL SECURITY;
-- The trainer's alone: a portal session has no business minting links.
CREATE POLICY share_links_isolation ON share_links
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);
CREATE POLICY definer_access ON share_links TO coachpulse_definer USING (true) WITH CHECK (true);

COMMENT ON TABLE share_links IS
  'Workout recaps and progress reports sent to clients by link: a snapshot behind a hashed, revocable, expiring token.';
-- +goose StatementEnd

-- The same bootstrapping answer as invoice_lookup_by_share_token: whoever
-- opens a link has no tenant yet, so this returns identifiers for a secret
-- they already hold, and the caller binds the tenant before reading the page.
--
-- The kind is part of the question, so a recap's token opens nothing at a
-- report's address. The time is the caller's, because expiry is decided by
-- the same clock that set it.
-- +goose StatementBegin
CREATE FUNCTION share_link_lookup(p_token_hash bytea, p_kind text, p_now timestamptz)
RETURNS TABLE (share_link_id uuid, tenant_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id, s.tenant_id
    FROM share_links s
   WHERE s.token_hash = p_token_hash
     AND s.kind = p_kind
     AND s.revoked_at IS NULL
     AND s.expires_at > p_now;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  REVOKE EXECUTE ON FUNCTION share_link_lookup(bytea, text, timestamptz) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON share_links TO coachpulse_app;
    GRANT EXECUTE ON FUNCTION share_link_lookup(bytea, text, timestamptz) TO coachpulse_app;
  END IF;
  -- See 20260929090000_definer_role.sql: the hand-over needs CREATE for a moment.
  GRANT CREATE ON SCHEMA public TO coachpulse_definer;
  ALTER FUNCTION share_link_lookup(bytea, text, timestamptz) OWNER TO coachpulse_definer;
  REVOKE CREATE ON SCHEMA public FROM coachpulse_definer;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP FUNCTION IF EXISTS share_link_lookup(bytea, text, timestamptz);
DROP TABLE IF EXISTS share_links;
-- +goose StatementEnd
