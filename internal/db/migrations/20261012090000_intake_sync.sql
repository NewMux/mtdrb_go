-- Intake over sync: waivers, drawn signatures and tags reach every device.
--
-- A trainer takes on a new client on a gym floor: contact details, a goal, the
-- PAR-Q, the waiver signed there and then, the first measurements. All of it
-- has to work without signal, which means the waiver's text must already be on
-- the device and every row written has to travel through the sync cursor.
--
-- 1. Waivers become a sync collection. A device shows the text the client is
--    about to sign, so it needs the document; a new version retires the old
--    one (is_active), and that update has to reach devices too.
--
-- 2. A signature can carry the client's drawn signature as SVG path data, a
--    few kilobytes of vector strokes written on the device with no signal.
--    Uploading an image needs a presigned URL (online only), and a waiver
--    signed on a gym floor cannot wait for one. It stays off devices, like
--    signed_body and signed_ip: it is evidence, not something to display.
--    waiver_signatures took server_seq only as an insert default, so an
--    insert did not take the writer lock bump_sync_seq holds
--    (20261001090000_sync_integrity.sql) and a pull could skip a signature
--    committed out of order. It now has the trigger every synced table has.
--
-- 3. Tags sync. They had no server_seq and were deleted outright, so a device
--    could never learn a tag was gone. Now they are sequenced and soft
--    deleted; a client's tags travel on the client's own row (tag_ids), and
--    changing them touches that row so its server_seq moves.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE waivers ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE waivers ADD COLUMN server_seq bigint NOT NULL DEFAULT nextval('sync_seq');
CREATE INDEX waivers_seq_idx ON waivers (tenant_id, server_seq);
CREATE TRIGGER waivers_set_updated_at
  BEFORE UPDATE ON waivers FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER waivers_bump_seq
  BEFORE INSERT OR UPDATE ON waivers FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
-- +goose StatementEnd

-- +goose StatementBegin
-- Path data only (M, L, Q, C and numbers), so whatever renders it later
-- cannot be handed markup. 32 KB is several signatures' worth of strokes.
ALTER TABLE waiver_signatures ADD COLUMN signature_svg text
  CHECK (signature_svg IS NULL OR (length(signature_svg) <= 32768
         AND signature_svg ~ '^[MLQCZmlqcz0-9 .,-]+$'));
CREATE INDEX waiver_signatures_seq_idx ON waiver_signatures (tenant_id, server_seq);
CREATE TRIGGER waiver_signatures_bump_seq
  BEFORE INSERT OR UPDATE ON waiver_signatures FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE tags ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE tags ADD COLUMN deleted_at timestamptz;
ALTER TABLE tags ADD COLUMN server_seq bigint NOT NULL DEFAULT nextval('sync_seq');
-- A removed tag's name is free for a new one.
DROP INDEX tags_tenant_name_key;
CREATE UNIQUE INDEX tags_tenant_name_key ON tags (tenant_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX tags_seq_idx ON tags (tenant_id, server_seq);
CREATE TRIGGER tags_set_updated_at
  BEFORE UPDATE ON tags FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER tags_bump_seq
  BEFORE INSERT OR UPDATE ON tags FOR EACH ROW EXECUTE FUNCTION bump_sync_seq();
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TRIGGER IF EXISTS tags_bump_seq ON tags;
DROP TRIGGER IF EXISTS tags_set_updated_at ON tags;
DROP INDEX IF EXISTS tags_seq_idx;
-- Removed tags go for good on the way down: the old index cannot hold a
-- removed name next to a live one.
DELETE FROM tags WHERE deleted_at IS NOT NULL;
DROP INDEX IF EXISTS tags_tenant_name_key;
CREATE UNIQUE INDEX tags_tenant_name_key ON tags (tenant_id, lower(name));
ALTER TABLE tags DROP COLUMN IF EXISTS server_seq;
ALTER TABLE tags DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE tags DROP COLUMN IF EXISTS updated_at;

DROP TRIGGER IF EXISTS waiver_signatures_bump_seq ON waiver_signatures;
DROP INDEX IF EXISTS waiver_signatures_seq_idx;
ALTER TABLE waiver_signatures DROP COLUMN IF EXISTS signature_svg;

DROP TRIGGER IF EXISTS waivers_bump_seq ON waivers;
DROP TRIGGER IF EXISTS waivers_set_updated_at ON waivers;
DROP INDEX IF EXISTS waivers_seq_idx;
ALTER TABLE waivers DROP COLUMN IF EXISTS server_seq;
ALTER TABLE waivers DROP COLUMN IF EXISTS updated_at;
-- +goose StatementEnd
