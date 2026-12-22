-- The language a client is written to in.
--
-- The app's messages have always been able to go out in either language, but
-- the pages behind their links were English only and nothing remembered which
-- one a client reads. NULL follows the practice's own language, so nobody has
-- to be asked before a page is right for most of the roster.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE clients
  ADD COLUMN language text CONSTRAINT clients_language_known CHECK (language IN ('en', 'ar'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE clients DROP COLUMN language;
-- +goose StatementEnd
