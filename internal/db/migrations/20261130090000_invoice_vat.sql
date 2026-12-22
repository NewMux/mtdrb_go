-- VAT on invoices.
--
-- A practice registered for VAT collects it for the tax authority: it is
-- never the practice's money. Until now an invoice carried one figure, and
-- all of it was posted as deferred or earned revenue, so profit was too high
-- by the tax. An invoice issued by a registered practice now freezes, per
-- line and for the whole invoice, what it is before VAT, the rate, and the
-- VAT, with the registration number it was issued under. The VAT is posted to
-- its own liability account (internal/ledger, SlugVATPayable).
--
-- The rule for the split is one place in the code: internal/billing/vat.go.
--
-- All of it is NULL on an invoice without VAT: a draft, one issued by a
-- practice that is not registered, and every invoice issued before this
-- migration. Those are left exactly as they were sent. Working out VAT for
-- them now would mean guessing a rate nobody printed.

-- +goose Up
-- +goose StatementBegin
ALTER TABLE invoices
  ADD COLUMN net_minor   bigint,
  ADD COLUMN vat_minor   bigint,
  ADD COLUMN vat_rate_bp integer,
  ADD COLUMN vat_number  text,
  ADD CONSTRAINT invoices_vat_split CHECK (
    (net_minor IS NULL AND vat_minor IS NULL AND vat_rate_bp IS NULL AND vat_number IS NULL)
    OR (net_minor >= 0 AND vat_minor >= 0 AND vat_rate_bp BETWEEN 0 AND 10000
        AND net_minor + vat_minor = total_minor)),
  -- A draft is still being written, and the rate could change before it goes.
  ADD CONSTRAINT invoices_vat_at_issue CHECK (vat_rate_bp IS NULL OR number IS NOT NULL);

ALTER TABLE invoice_lines
  ADD COLUMN net_minor   bigint,
  ADD COLUMN vat_minor   bigint,
  ADD COLUMN vat_rate_bp integer,
  ADD CONSTRAINT invoice_lines_vat_split CHECK (
    (net_minor IS NULL AND vat_minor IS NULL AND vat_rate_bp IS NULL)
    OR (net_minor >= 0 AND vat_minor >= 0 AND vat_rate_bp BETWEEN 0 AND 10000
        AND net_minor + vat_minor = amount_minor));

COMMENT ON COLUMN invoices.vat_minor IS
  'VAT inside total_minor, frozen at issue. NULL when none was recorded, which is not the same as a rate of zero.';
COMMENT ON COLUMN invoices.vat_number IS
  'The practice''s VAT registration number on the day of issue.';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE invoice_lines
  DROP CONSTRAINT invoice_lines_vat_split,
  DROP COLUMN net_minor, DROP COLUMN vat_minor, DROP COLUMN vat_rate_bp;
ALTER TABLE invoices
  DROP CONSTRAINT invoices_vat_at_issue,
  DROP CONSTRAINT invoices_vat_split,
  DROP COLUMN net_minor, DROP COLUMN vat_minor, DROP COLUMN vat_rate_bp, DROP COLUMN vat_number;
-- +goose StatementEnd
