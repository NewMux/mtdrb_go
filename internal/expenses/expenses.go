// Package expenses records what the practice spends: rent, equipment, the
// certification that expires in March.
//
// An expense is posted the moment it is recorded, so profit is right that
// day, and it is append-only from then on. A mistake is voided, which posts a
// reversing entry on the same date, and entered again. The trainer sees "a
// voided expense"; the books keep both entries.
package expenses

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
)

// Expense is one cost the practice paid.
type Expense struct {
	ID          ids.ID     `json:"id"`
	SpentOn     dates.Date `json:"spent_on"`
	AmountMinor int64      `json:"amount_minor"`
	Currency    string     `json:"currency"`
	// Category is the slug of the expense account it was posted to.
	Category       ledger.Slug       `json:"category"`
	Instrument     ledger.Instrument `json:"instrument"`
	Vendor         string            `json:"vendor"`
	Notes          string            `json:"notes"`
	ReceiptMediaID *ids.ID           `json:"receipt_media_id"`
	JournalEntryID ids.ID            `json:"journal_entry_id"`
	VoidedAt       *time.Time        `json:"voided_at"`
	VoidReason     string            `json:"void_reason"`
	VoidEntryID    *ids.ID           `json:"void_entry_id"`
	CreatedAt      time.Time         `json:"created_at"`
	ServerSeq      int64             `json:"server_seq"`
}

// RecordInput describes an expense to record.
type RecordInput struct {
	// ID is the device-minted id. It makes the expense itself the unit of
	// idempotency: the same expense arriving twice, under any request or
	// operation id, is posted once.
	ID         *ids.ID
	SpentOn    time.Time
	Amount     int64
	Currency   string
	Category   ledger.Slug
	Instrument ledger.Instrument
	Vendor     string
	Notes      string
	// ReceiptMediaID names an uploaded, confirmed receipt.
	ReceiptMediaID *ids.ID
	By             *ids.ID
}

// Service records and lists expenses.
type Service struct {
	ledger *ledger.Service
	clock  clock.Clock
}

// NewService builds the expenses service.
func NewService(l *ledger.Service, c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{ledger: l, clock: c}
}

const columns = `id, spent_on, amount_minor, currency, category, instrument::text, vendor, notes,
	receipt_media_id, journal_entry_id, voided_at, void_reason, void_entry_id, created_at, server_seq`

func scan(row pgx.Row) (Expense, error) {
	var e Expense
	var spentOn time.Time
	var category, instrument string
	err := row.Scan(&e.ID, &spentOn, &e.AmountMinor, &e.Currency, &category, &instrument, &e.Vendor,
		&e.Notes, &e.ReceiptMediaID, &e.JournalEntryID, &e.VoidedAt, &e.VoidReason, &e.VoidEntryID,
		&e.CreatedAt, &e.ServerSeq)
	e.SpentOn, e.Category, e.Instrument = dates.Of(spentOn), ledger.Slug(category), ledger.Instrument(instrument)
	return e, err
}

// Record posts an expense.
//
//	DR <category's expense account>
//	CR Cash | Bank | Digital Wallet   by instrument
func (s *Service) Record(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in RecordInput) (Expense, error) {
	id := db.ResolveID(in.ID)
	if in.ID != nil {
		existing, err := s.Get(ctx, tx, id)
		if err == nil {
			return existing, nil
		}
		if errs.KindOf(err) != errs.KindNotFound {
			return Expense{}, err
		}
	}

	var practiceCurrency, zone string
	if err := tx.QueryRow(ctx, `SELECT default_currency, timezone FROM tenants WHERE id = $1`,
		tenantID).Scan(&practiceCurrency, &zone); err != nil {
		return Expense{}, errs.Internal(err, "load practice for expense")
	}
	if err := s.validate(ctx, tx, &in, practiceCurrency); err != nil {
		return Expense{}, err
	}

	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.UTC
	}
	today := dates.Of(s.clock.Now().In(loc)).Time()
	spentOn := today
	if !in.SpentOn.IsZero() {
		spentOn = dates.Of(in.SpentOn).Time()
	}
	// A day of slack, for a trainer travelling ahead of the practice's zone.
	// Beyond it the date is a slip of the thumb, and an expense dated 2062
	// would sit in the books unseen until then.
	if spentOn.After(today.AddDate(0, 0, 1)) {
		return Expense{}, errs.Invalid(errs.CodeValidation, "an expense cannot be dated in the future").
			WithField("spent_on", "must not be after today")
	}

	memo := in.Vendor
	if memo == "" {
		memo = "expense"
	}
	posted, err := s.ledger.PostExpense(ctx, tx, id, in.Category,
		money.New(in.Amount, practiceCurrency), in.Instrument, spentOn, memo, in.By)
	if err != nil {
		return Expense{}, err
	}

	expense, err := scan(tx.QueryRow(ctx, `
		INSERT INTO expenses (id, tenant_id, spent_on, amount_minor, currency, category, instrument,
		                      vendor, notes, receipt_media_id, journal_entry_id, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7::payment_instrument, $8, $9, $10, $11, $12)
		RETURNING `+columns,
		id, tenantID, spentOn, in.Amount, practiceCurrency, string(in.Category), string(in.Instrument),
		in.Vendor, in.Notes, in.ReceiptMediaID, posted.ID, in.By))
	if err != nil {
		if db.IsUniqueViolation(err, "expenses_pkey") {
			// Not visible above, so it is another practice's row.
			return Expense{}, db.ErrIDTakenElsewhere("expense")
		}
		return Expense{}, errs.Internal(err, "record expense")
	}
	return expense, nil
}

func (s *Service) validate(ctx context.Context, tx pgx.Tx, in *RecordInput, practiceCurrency string) error {
	if in.Amount <= 0 {
		return errs.Invalid(errs.CodeValidation, "an expense must be a positive amount").
			WithField("amount_minor", "must be greater than zero")
	}
	if c := strings.ToUpper(strings.TrimSpace(in.Currency)); c != "" && c != practiceCurrency {
		return errs.Invalid(errs.CodeValidation, "the expense is in %s but the books are in %s", c, practiceCurrency).
			WithField("currency", "must be the practice's currency")
	}
	if !in.Instrument.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown payment instrument %q", in.Instrument).
			WithField("instrument", "must be cash, bank_transfer, cheque or digital_wallet")
	}
	known, err := s.ledger.IsExpenseAccount(ctx, tx, in.Category)
	if err != nil {
		return err
	}
	if !known {
		return errs.Invalid(errs.CodeValidation, "unknown expense category %q", in.Category).
			WithField("category", "is not one of this practice's expense categories")
	}
	if in.Vendor = strings.TrimSpace(in.Vendor); utf8.RuneCountInString(in.Vendor) > 200 {
		return errs.Invalid(errs.CodeValidation, "the vendor is too long").
			WithField("vendor", "must be 200 characters or fewer")
	}
	if in.Notes = strings.TrimSpace(in.Notes); utf8.RuneCountInString(in.Notes) > 2000 {
		return errs.Invalid(errs.CodeValidation, "the notes are too long").
			WithField("notes", "must be 2000 characters or fewer")
	}
	if in.ReceiptMediaID != nil {
		return checkReceipt(ctx, tx, *in.ReceiptMediaID)
	}
	return nil
}

// checkReceipt makes sure the media is a receipt that actually arrived.
//
// Row-level security already hides another practice's file; the rest matters
// because an upload that never finished, or a client's progress photo, would
// be opened from the expense as if it were the receipt.
func checkReceipt(ctx context.Context, tx pgx.Tx, id ids.ID) error {
	var ok bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM media_objects
		                WHERE id = $1 AND kind = 'receipt'
		                  AND confirmed_at IS NOT NULL AND deleted_at IS NULL)`, id).Scan(&ok); err != nil {
		return errs.Internal(err, "check receipt")
	}
	if !ok {
		return errs.Invalid(errs.CodeValidation, "that receipt has not been uploaded").
			WithField("receipt_media_id", "must name a confirmed receipt")
	}
	return nil
}

// AttachReceipt sets, replaces or (with nil) removes an expense's receipt.
//
// Separate from recording, because a photo needs a connection and an expense
// does not: one recorded offline gets its receipt when there is signal.
func (s *Service) AttachReceipt(ctx context.Context, tx pgx.Tx, id ids.ID, media *ids.ID) (Expense, error) {
	if media != nil {
		if err := checkReceipt(ctx, tx, *media); err != nil {
			return Expense{}, err
		}
	}
	expense, err := scan(tx.QueryRow(ctx,
		`UPDATE expenses SET receipt_media_id = $2 WHERE id = $1 RETURNING `+columns, id, media))
	if err != nil {
		if db.IsNoRows(err) {
			return Expense{}, errs.NotFound("expense")
		}
		return Expense{}, errs.Internal(err, "attach receipt")
	}
	return expense, nil
}

// Void takes an expense entered in error back out of the books, by posting
// its reversing entry on the expense's own date.
//
// Voiding one already void answers with it as it is: two devices that both
// voided the same mistake agree on the outcome, and neither needs telling.
func (s *Service) Void(ctx context.Context, tx pgx.Tx, id ids.ID, reason string, by *ids.ID) (Expense, error) {
	expense, err := scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM expenses WHERE id = $1 FOR UPDATE`, id))
	if err != nil {
		if db.IsNoRows(err) {
			return Expense{}, errs.NotFound("expense")
		}
		return Expense{}, errs.Internal(err, "load expense")
	}
	if expense.VoidedAt != nil {
		return expense, nil
	}
	if reason = strings.TrimSpace(reason); utf8.RuneCountInString(reason) > 500 {
		return Expense{}, errs.Invalid(errs.CodeValidation, "the reason is too long").
			WithField("reason", "must be 500 characters or fewer")
	}

	memo := "expense voided"
	if reason != "" {
		memo += ": " + reason
	}
	reversal, err := s.ledger.Reverse(ctx, tx, expense.JournalEntryID, memo, by)
	if err != nil {
		return Expense{}, err
	}
	voided, err := scan(tx.QueryRow(ctx, `
		UPDATE expenses SET voided_at = $2, void_reason = $3, void_entry_id = $4
		 WHERE id = $1 RETURNING `+columns, id, s.clock.Now(), reason, reversal.ID))
	if err != nil {
		return Expense{}, errs.Internal(err, "void expense")
	}
	return voided, nil
}

// Get loads one expense.
func (s *Service) Get(ctx context.Context, tx pgx.Tx, id ids.ID) (Expense, error) {
	expense, err := scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM expenses WHERE id = $1`, id))
	if err != nil {
		if db.IsNoRows(err) {
			return Expense{}, errs.NotFound("expense")
		}
		return Expense{}, errs.Internal(err, "load expense")
	}
	return expense, nil
}

// Filter narrows a listing. Zero values do not filter.
type Filter struct {
	From, To time.Time
	Category ledger.Slug
	Limit    int
	Offset   int
}

// List returns expenses, newest first, voided ones included: the trail is
// the point, and the caller can see which they are.
func (s *Service) List(ctx context.Context, tx pgx.Tx, f Filter) ([]Expense, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	if f.Offset < 0 {
		f.Offset = 0
	}
	var from, to *time.Time
	if !f.From.IsZero() {
		from = &f.From
	}
	if !f.To.IsZero() {
		to = &f.To
	}
	rows, err := tx.Query(ctx, `
		SELECT `+columns+`
		  FROM expenses
		 WHERE ($1::date IS NULL OR spent_on >= $1)
		   AND ($2::date IS NULL OR spent_on <= $2)
		   AND ($3 = '' OR category = $3)
		 ORDER BY spent_on DESC, created_at DESC, id DESC
		 LIMIT $4 OFFSET $5`, from, to, string(f.Category), f.Limit, f.Offset)
	if err != nil {
		return nil, errs.Internal(err, "list expenses")
	}
	defer rows.Close()

	out := []Expense{}
	for rows.Next() {
		e, err := scan(rows)
		if err != nil {
			return nil, errs.Internal(err, "scan expense")
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read expenses")
	}
	return out, nil
}
