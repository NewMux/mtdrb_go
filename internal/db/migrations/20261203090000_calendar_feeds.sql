-- The practice's calendar, for a phone or desktop calendar to subscribe to.
--
-- One-way: a calendar app reads it and can change nothing. It shares the rules
-- of every other link that opens without an account: 32 random bytes of which
-- only the hash is kept, so the address is shown once and replaced, never
-- shown again; and it can be turned off.
--
-- Clients' first names are left out unless the trainer asks for them, because
-- this copy ends up wherever the calendar app keeps things.

-- +goose Up
-- +goose StatementBegin
CREATE TABLE calendar_feeds (
  id                   uuid PRIMARY KEY,
  tenant_id            uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash           bytea       NOT NULL UNIQUE,
  include_client_names boolean     NOT NULL DEFAULT false,
  created_by           uuid        REFERENCES users(id),
  created_at           timestamptz NOT NULL,
  revoked_at           timestamptz
);
-- One address that works. Making another closes the last.
CREATE UNIQUE INDEX calendar_feeds_live_key ON calendar_feeds (tenant_id) WHERE revoked_at IS NULL;
CREATE INDEX calendar_feeds_tenant_idx ON calendar_feeds (tenant_id, created_at DESC);

ALTER TABLE calendar_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_feeds FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_feeds_isolation ON calendar_feeds
  USING (tenant_id = current_tenant_id() AND current_client_id() IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() AND current_client_id() IS NULL);
CREATE POLICY definer_access ON calendar_feeds TO coachpulse_definer USING (true) WITH CHECK (true);

COMMENT ON TABLE calendar_feeds IS
  'Read-only calendar subscription addresses: hashed, one live per practice, revocable.';
-- +goose StatementEnd

-- As share_link_lookup: identifiers for a secret the caller already holds,
-- from which the tenant is bound before anything is read.
-- +goose StatementBegin
CREATE FUNCTION calendar_feed_lookup(p_token_hash bytea)
RETURNS TABLE (tenant_id uuid, include_client_names boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT f.tenant_id, f.include_client_names
    FROM calendar_feeds f
    JOIN tenants t ON t.id = f.tenant_id
   WHERE f.token_hash = p_token_hash
     AND f.revoked_at IS NULL
     AND t.deleted_at IS NULL;
$$;
-- +goose StatementEnd

-- +goose StatementBegin
DO $$
BEGIN
  REVOKE EXECUTE ON FUNCTION calendar_feed_lookup(bytea) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coachpulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_feeds TO coachpulse_app;
    GRANT EXECUTE ON FUNCTION calendar_feed_lookup(bytea) TO coachpulse_app;
  END IF;
  GRANT CREATE ON SCHEMA public TO coachpulse_definer;
  ALTER FUNCTION calendar_feed_lookup(bytea) OWNER TO coachpulse_definer;
  REVOKE CREATE ON SCHEMA public FROM coachpulse_definer;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP FUNCTION IF EXISTS calendar_feed_lookup(bytea);
DROP TABLE IF EXISTS calendar_feeds;
-- +goose StatementEnd
