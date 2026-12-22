// Package erasure forgets a client who asks to be forgotten.
//
// Removing a client (crm.Service.Delete) only hides them. That is right for
// tidying a roster and wrong for a privacy request, which is about the data
// and not the list. It cannot be a plain DELETE either: invoices, payments,
// credits and the journal behind them are the practice's own accounts, which
// it has to keep and which are append-only (ADR 0001).
//
// So the person goes and the numbers stay. Everything that describes them is
// deleted: contact details, health answers, signatures, measurements, photos,
// goals, notes, injuries, workouts, what was shared about them, and the
// copies replay protection keeps. What the books refer to is kept, under a
// client row that names nobody. No ledger entry is posted, changed or removed,
// so every balance is the same afterwards.
//
// What it cannot reach is listed for the owner instead (Kept): the words they
// typed into records that may not change, such as the reason for a reversed
// payment, and records about more than one person, such as a group session.
package erasure

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/media"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Name stands where the client's name was: on old invoices, in the exports,
// in the list of payments.
const Name = "Erased client"

// Removed counts what is gone for good.
type Removed struct {
	Files         int `json:"files"`
	Photos        int `json:"photos"`
	Measurements  int `json:"measurements"`
	Workouts      int `json:"workouts"`
	Programs      int `json:"programs"`
	Goals         int `json:"goals"`
	Notes         int `json:"notes"`
	Injuries      int `json:"injuries"`
	HealthAnswers int `json:"health_answers"`
	Signatures    int `json:"signatures"`
	SharedPages   int `json:"shared_pages"`
	Drafts        int `json:"draft_invoices"`
	Bookings      int `json:"bookings"`
}

// Kept counts what the books still hold, with no name on it.
type Kept struct {
	Invoices int `json:"invoices"`
	// OpenInvoices are still owed. They can be paid or voided as before.
	OpenInvoices int `json:"open_invoices"`
	Payments     int `json:"payments"`
	Packages     int `json:"packages"`
	// UnusedCredits are sessions paid for and not taken. They stay a
	// liability until the package expires.
	UnusedCredits int `json:"unused_credits"`
	Sessions      int `json:"sessions"`
}

// Result is what an erasure did.
type Result struct {
	ClientID ids.ID    `json:"client_id"`
	ErasedAt time.Time `json:"erased_at"`
	Removed  Removed   `json:"removed"`
	Kept     Kept      `json:"kept"`
}

// Service erases clients.
type Service struct {
	media *media.Service
	clock clock.Clock
}

// NewService builds the erasure service.
func NewService(m *media.Service, c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{media: m, clock: c}
}

// Erase forgets one client. fullName is what the owner typed to confirm, and
// has to be the client's name: there is no undoing this, and the id in the
// address says nothing to the person who sent it.
//
// Erasing twice is harmless: a retry after a lost answer reports the same
// erasure with nothing more to remove.
func (s *Service) Erase(ctx context.Context, tx pgx.Tx, clientID ids.ID, fullName string) (Result, error) {
	out := Result{ClientID: clientID}

	// Held to the end. Anything filing a record about this client takes the
	// row FOR KEY SHARE first (refuse_erased_client), so it either lands before
	// this and is deleted with the rest, or waits and is refused.
	var name string
	var erasedAt *time.Time
	err := tx.QueryRow(ctx,
		`SELECT full_name, erased_at FROM clients WHERE id = $1 FOR UPDATE`, clientID).Scan(&name, &erasedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Result{}, errs.NotFound("client")
	}
	if err != nil {
		return Result{}, errs.Internal(err, "load client")
	}
	if erasedAt != nil {
		out.ErasedAt = *erasedAt
		out.Kept, err = kept(ctx, tx, clientID)
		return out, err
	}
	if !sameName(name, fullName) {
		return Result{}, errs.Invalid(errs.CodeValidation, "that is not this client's name").
			WithField("full_name", "must be the client's full name, to confirm")
	}

	// The copies replay protection keeps, found by the ids inside them, so
	// before those ids are gone. The entry stays, so a resent payment is still
	// recognised; only what it answered is emptied.
	const theirIDs = `WITH theirs AS (
		SELECT '%' || $1::uuid::text || '%' AS id
		UNION ALL SELECT '%' || id::text || '%' FROM workout_sessions WHERE client_id = $1
		UNION ALL SELECT '%' || id::text || '%' FROM invoices WHERE client_id = $1
		UNION ALL SELECT '%' || id::text || '%' FROM session_attendees WHERE client_id = $1) `
	if err := s.exec(ctx, tx, nil, "clear sync results", theirIDs+`
		UPDATE sync_applied_ops o SET result = NULL
		 WHERE o.result IS NOT NULL AND EXISTS (SELECT 1 FROM theirs t WHERE o.result::text LIKE t.id)`, clientID); err != nil {
		return Result{}, err
	}
	if err := s.exec(ctx, tx, nil, "clear stored responses", theirIDs+`
		UPDATE idempotency_keys k SET response_body = '{}'::bytea
		 WHERE k.response_body IS NOT NULL
		   AND EXISTS (SELECT 1 FROM theirs t WHERE convert_from(k.response_body, 'UTF8') LIKE t.id)`, clientID); err != nil {
		return Result{}, err
	}

	// Files next, while the rows that point at them are still here.
	if err := s.exec(ctx, tx, nil, "delete photos already removed",
		`DELETE FROM progress_photos WHERE client_id = $1 AND deleted_at IS NOT NULL`, clientID); err != nil {
		return Result{}, err
	}
	if err := s.exec(ctx, tx, &out.Removed.Photos, "delete photos",
		`DELETE FROM progress_photos WHERE client_id = $1`, clientID); err != nil {
		return Result{}, err
	}
	if out.Removed.Files, err = s.media.EraseClient(ctx, tx, clientID); err != nil {
		return Result{}, err
	}

	for _, d := range []struct {
		into  *int
		what  string
		query string
	}{
		// Shared pages before workouts: a recap's row goes with its workout and
		// would not be counted.
		{&out.Removed.SharedPages, "delete shared pages", `DELETE FROM share_links WHERE client_id = $1`},
		// What the trainer had already deleted is still here as a marker for
		// other devices. It goes too, uncounted: they are told about what they
		// could see.
		{nil, "delete notes already removed", `DELETE FROM client_notes WHERE client_id = $1 AND deleted_at IS NOT NULL`},
		{nil, "delete workouts already removed", `DELETE FROM workout_sessions WHERE client_id = $1 AND deleted_at IS NOT NULL`},
		{nil, "delete measurements already removed", `DELETE FROM biometric_entries WHERE client_id = $1 AND deleted_at IS NOT NULL`},
		{nil, "delete goals already removed", `DELETE FROM client_goals WHERE client_id = $1 AND deleted_at IS NOT NULL`},
		{nil, "delete injuries already removed", `DELETE FROM client_injuries WHERE client_id = $1 AND deleted_at IS NOT NULL`},
		{&out.Removed.Notes, "delete notes", `DELETE FROM client_notes WHERE client_id = $1`},
		{&out.Removed.Workouts, "delete workouts", `DELETE FROM workout_sessions WHERE client_id = $1`},
		{&out.Removed.Programs, "delete programme assignments", `DELETE FROM program_assignments WHERE client_id = $1`},
		{&out.Removed.Measurements, "delete measurements", `DELETE FROM biometric_entries WHERE client_id = $1`},
		{&out.Removed.Goals, "delete goals", `DELETE FROM client_goals WHERE client_id = $1`},
		{&out.Removed.Injuries, "delete injuries", `DELETE FROM client_injuries WHERE client_id = $1`},
		{&out.Removed.HealthAnswers, "delete health answers", `DELETE FROM parq_responses WHERE client_id = $1`},
		{&out.Removed.Signatures, "delete signatures", `DELETE FROM waiver_signatures WHERE client_id = $1`},
		{nil, "delete tags", `DELETE FROM client_tags WHERE client_id = $1`},

		// The calendar. A session that was theirs alone loses its words and,
		// if it has not been marked, its slot; one shared with others keeps
		// both. No credit is charged for a booking that ends this way.
		{nil, "clear session details", `
			UPDATE sessions s SET notes = '', location = '',
			       status = CASE WHEN s.status = 'scheduled' AND sa.status = 'scheduled' THEN 'cancelled' ELSE s.status END,
			       cancelled_at = CASE WHEN s.status = 'scheduled' AND sa.status = 'scheduled' THEN now() ELSE s.cancelled_at END
			  FROM session_attendees sa
			 WHERE sa.session_id = s.id AND sa.client_id = $1
			   AND NOT EXISTS (SELECT 1 FROM session_attendees o WHERE o.session_id = s.id AND o.client_id <> $1)`},
		{&out.Removed.Bookings, "cancel bookings", `
			UPDATE session_attendees SET status = 'early_cancel', marked_at = now()
			 WHERE client_id = $1 AND status = 'scheduled'`},
		{nil, "clear attendance notes", `UPDATE session_attendees SET notes = '' WHERE client_id = $1 AND notes <> ''`},

		// The books. Every number stays. The words beside them, which can name
		// anyone, and the links that open an invoice without signing in, go.
		// Before the drafts it made, so that it cannot make another.
		{nil, "delete repeating invoices", `DELETE FROM recurring_invoices WHERE client_id = $1`},
		{&out.Removed.Drafts, "delete drafts", `
			UPDATE invoices SET deleted_at = now() WHERE client_id = $1 AND status = 'draft' AND deleted_at IS NULL`},
		{nil, "clear invoice words", `
			UPDATE invoices SET notes = '', void_reason = CASE WHEN void_reason IS NULL THEN NULL ELSE '' END,
			       share_token_hash = NULL, share_created_at = NULL, share_revoked_at = NULL
			 WHERE client_id = $1`},
		{nil, "clear payment words", `
			UPDATE payments SET notes = '', reference = '' WHERE client_id = $1 AND (notes <> '' OR reference <> '')`},
	} {
		if err := s.exec(ctx, tx, d.into, d.what, d.query, clientID); err != nil {
			return Result{}, err
		}
	}

	// To the microsecond, which is what the column keeps and a retry reports.
	out.ErasedAt = s.clock.Now().UTC().Truncate(time.Microsecond)
	if _, err := tx.Exec(ctx, `
		UPDATE clients SET full_name = $2, email = NULL, phone = NULL, date_of_birth = NULL,
		       emergency_contact_name = NULL, emergency_contact_phone = NULL, medical_notes_encrypted = NULL,
		       allow_overdraft = NULL, default_rate_minor = NULL, language = NULL, notes = '', status = 'archived',
		       deleted_at = coalesce(deleted_at, $3), erased_at = $3
		 WHERE id = $1`, clientID, Name, out.ErasedAt); err != nil {
		return Result{}, errs.Internal(err, "erase client")
	}
	out.Kept, err = kept(ctx, tx, clientID)
	return out, err
}

func (s *Service) exec(ctx context.Context, tx pgx.Tx, into *int, what, query string, clientID ids.ID) error {
	tag, err := tx.Exec(ctx, query, clientID)
	if err != nil {
		return errs.Internal(err, "%s", what)
	}
	if into != nil {
		*into = int(tag.RowsAffected())
	}
	return nil
}

func kept(ctx context.Context, tx pgx.Tx, clientID ids.ID) (Kept, error) {
	var k Kept
	err := tx.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM invoices WHERE client_id = $1 AND deleted_at IS NULL),
		       (SELECT count(*) FROM invoices WHERE client_id = $1 AND deleted_at IS NULL AND status IN ('issued', 'partially_paid')),
		       (SELECT count(*) FROM payments WHERE client_id = $1),
		       (SELECT count(*) FROM packages WHERE client_id = $1),
		       (SELECT coalesce(sum(greatest(credits_remaining, 0)), 0) FROM packages WHERE client_id = $1 AND status = 'active'),
		       (SELECT count(*) FROM session_attendees WHERE client_id = $1 AND status NOT IN ('scheduled', 'early_cancel'))`,
		clientID).Scan(&k.Invoices, &k.OpenInvoices, &k.Payments, &k.Packages, &k.UnusedCredits, &k.Sessions)
	return k, errs.Wrap(err, "count what is kept")
}

// sameName forgives case and spacing, which say nothing about who is meant.
func sameName(a, b string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(a), " "), strings.Join(strings.Fields(b), " "))
}
