-- One plan (docs/PLAN-v2.md: "Single plan; no client limits or plan gating").
--
-- Origin's line sold a capped Starter tier (25 active clients, one location,
-- no shop or insights) beside Pro. This branch sells one plan with the whole
-- product, so Starter goes: any practice on it moves to Pro, which keeps its
-- status, renewal date and cancellation exactly as they were, and the column
-- no longer accepts it. The plan columns themselves stay: they are where a
-- store subscription will record a practice's standing (subscription.Provider).
--
-- tenants FORCEs row-level security, which binds the migrating role too
-- unless it is a superuser, so the update runs as coachpulse_definer, the
-- role whose policy reads across practices (20260929090000_definer_role.sql).
-- The update bumps server_seq, so devices pull the settings row again.

-- +goose Up
-- +goose StatementBegin
SET LOCAL ROLE coachpulse_definer;
UPDATE tenants SET plan = 'pro' WHERE plan = 'starter';
RESET ROLE;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE tenants
  DROP CONSTRAINT tenants_plan_check,
  ADD CONSTRAINT tenants_plan_check CHECK (plan IN ('trial', 'pro'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
-- Which practices were on Starter is not recorded, so they stay on Pro.
ALTER TABLE tenants
  DROP CONSTRAINT tenants_plan_check,
  ADD CONSTRAINT tenants_plan_check CHECK (plan IN ('trial', 'starter', 'pro'));
-- +goose StatementEnd
