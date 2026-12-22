// Package shares sends a client something to look at: the recap of a workout,
// or their month.
//
// A trainer's client has no account, so what they get is a link. The page
// behind it is a snapshot taken when the trainer sent it, reachable only with
// a token that is never stored, and it closes when it is revoked, when it
// expires, or when the client or the workout is deleted.
package shares

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
	"github.com/NewMux/mtdrb_go/internal/platform/sharetoken"
	"github.com/NewMux/mtdrb_go/internal/reports"
)

// Kind is what a link opens.
type Kind string

// The kinds of link.
const (
	KindWorkout Kind = "workout"
	KindReport  Kind = "progress_report"
)

// How long a link opens for. A recap is read the same evening; a report is
// worth going back to. Neither should still open years later because nobody
// remembered to close it.
const (
	recapLifetime  = 90 * 24 * time.Hour
	reportLifetime = 365 * 24 * time.Hour
)

const maxMessage = 2000

// Service mints, lists, revokes and opens share links.
type Service struct {
	clock clock.Clock
}

// NewService builds the shares service.
func NewService(c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{clock: c}
}

// Link is a share link as the trainer sees it afterwards. The address is not
// here because it cannot be: only the hash of its token was kept.
type Link struct {
	ID        ids.ID  `json:"id"`
	Kind      Kind    `json:"kind"`
	ClientID  ids.ID  `json:"client_id"`
	WorkoutID *ids.ID `json:"workout_id"`
	// Day is the day of the workout, or the first of the month reported.
	Day       dates.Date `json:"day"`
	CreatedAt time.Time  `json:"created_at"`
	ExpiresAt time.Time  `json:"expires_at"`
}

// NewLink is a link just made, with the one copy of its address there is.
type NewLink struct {
	Link
	URL   string `json:"url"`
	Token string `json:"token"`
}

// RecapInput is what the trainer chooses about a recap.
type RecapInput struct {
	Message string
	// IncludeNotes puts the trainer's notes on the exercises and sets on the
	// page. Off unless asked for: a coaching note is written for the trainer.
	IncludeNotes bool
	// DurationMinutes is the logger's own timer; the server never saw it run.
	DurationMinutes *int
	Units           Units
}

// ReportInput is what the trainer chooses about a report.
type ReportInput struct {
	// Month is any day in the month reported.
	Month   time.Time
	Message string
	// IncludeMeasurements also decides goals about weight, body fat and
	// circumferences, which say the same thing.
	IncludeMeasurements bool
	Units               Units
}

func checkCommon(message string, units Units) (string, error) {
	message = strings.TrimSpace(message)
	if utf8.RuneCountInString(message) > maxMessage {
		return "", errs.Invalid(errs.CodeValidation, "the message is too long").
			WithField("message", "must be at most 2000 characters")
	}
	if units != Kilograms && units != Pounds {
		return "", errs.Invalid(errs.CodeValidation, "units must be kg or lb").
			WithField("units", "must be kg or lb")
	}
	return message, nil
}

// ShareWorkout mints a link to a finished workout's recap, replacing any link
// to the same workout.
func (s *Service) ShareWorkout(ctx context.Context, tx pgx.Tx, tenantID ids.ID, by *ids.ID, workoutID ids.ID, in RecapInput, baseURL string) (NewLink, error) {
	var err error
	if in.Message, err = checkCommon(in.Message, in.Units); err != nil {
		return NewLink{}, err
	}
	if d := in.DurationMinutes; d != nil && (*d < 1 || *d > 24*60) {
		return NewLink{}, errs.Invalid(errs.CodeValidation, "that is not how long a workout lasts").
			WithField("duration_minutes", "must be between 1 and 1440")
	}
	recap, clientID, err := buildRecap(ctx, tx, workoutID, in)
	if err != nil {
		return NewLink{}, err
	}
	return s.mint(ctx, tx, tenantID, by, Link{
		Kind: KindWorkout, ClientID: clientID, WorkoutID: &workoutID, Day: recap.PerformedOn,
	}, recap, recapLifetime, baseURL)
}

// ShareReport mints a link to a client's month, replacing any link to the same
// month.
func (s *Service) ShareReport(ctx context.Context, tx pgx.Tx, tenantID ids.ID, by *ids.ID, clientID ids.ID, in ReportInput, baseURL string) (NewLink, error) {
	var err error
	if in.Message, err = checkCommon(in.Message, in.Units); err != nil {
		return NewLink{}, err
	}
	practice, err := reports.LoadPractice(ctx, tx, tenantID, s.clock.Now())
	if err != nil {
		return NewLink{}, err
	}
	from := time.Date(in.Month.Year(), in.Month.Month(), 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 1, -1)
	if from.After(practice.Today) {
		return NewLink{}, errs.Invalid(errs.CodeValidation, "that month has not started yet").
			WithField("month", "must not be in the future")
	}
	complete := to.Before(practice.Today)
	if !complete {
		to = practice.Today
	}

	report, err := buildReport(ctx, tx, clientID, from, to, complete, practice.Location, in)
	if err != nil {
		return NewLink{}, err
	}
	if report.empty() {
		return NewLink{}, errs.Invalid(errs.CodeValidation, "nothing was recorded in that month").
			WithField("month", "has nothing to report")
	}
	return s.mint(ctx, tx, tenantID, by, Link{
		Kind: KindReport, ClientID: clientID, Day: report.From,
	}, report, reportLifetime, baseURL)
}

// mint stores the page and returns its address.
func (s *Service) mint(ctx context.Context, tx pgx.Tx, tenantID ids.ID, by *ids.ID, l Link, payload any, lifetime time.Duration, baseURL string) (NewLink, error) {
	token, err := sharetoken.New()
	if err != nil {
		return NewLink{}, errs.Internal(err, "generate share token")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return NewLink{}, errs.Internal(err, "encode shared page")
	}

	// Two taps at once must leave one link that works, not a constraint
	// error: the second waits here and then replaces the first.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM clients WHERE id = $1 FOR NO KEY UPDATE`, l.ClientID); err != nil {
		return NewLink{}, errs.Internal(err, "lock client for share link")
	}
	now := s.clock.Now()
	var period *time.Time
	if l.Kind == KindReport {
		p := l.Day.Time()
		period = &p
	}
	if _, err := tx.Exec(ctx, `
		UPDATE share_links SET revoked_at = $5, payload = '{}'
		 WHERE client_id = $1 AND kind = $2 AND revoked_at IS NULL
		   AND workout_session_id IS NOT DISTINCT FROM $3 AND period_start IS NOT DISTINCT FROM $4`,
		l.ClientID, l.Kind, l.WorkoutID, period, now); err != nil {
		return NewLink{}, errs.Internal(err, "replace share link")
	}

	l.ID, l.CreatedAt, l.ExpiresAt = ids.New(), now, now.Add(lifetime)
	if _, err := tx.Exec(ctx, `
		INSERT INTO share_links
		  (id, tenant_id, client_id, kind, workout_session_id, period_start, token_hash, payload, created_by, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
		l.ID, tenantID, l.ClientID, l.Kind, l.WorkoutID, period, sharetoken.Hash(token), body, by, l.CreatedAt, l.ExpiresAt); err != nil {
		return NewLink{}, errs.Internal(err, "store share link")
	}

	return NewLink{Link: l, Token: token, URL: strings.TrimRight(baseURL, "/") + l.Kind.path() + token}, nil
}

func (k Kind) path() string {
	if k == KindWorkout {
		return "/public/workouts/"
	}
	return "/public/reports/"
}

// openLink is what makes a link still open, beyond its token: neither the
// client, the workout nor the practice has been deleted since. Every table
// here is read through the caller's own row-level policies.
const openLink = `
	  FROM share_links s
	  JOIN clients c ON c.id = s.client_id AND c.deleted_at IS NULL
	  JOIN tenants t ON t.id = s.tenant_id AND t.deleted_at IS NULL
	  LEFT JOIN workout_sessions w ON w.id = s.workout_session_id
	 WHERE s.revoked_at IS NULL AND (s.workout_session_id IS NULL OR w.deleted_at IS NULL)`

// List returns a client's links that still open, newest first.
func (s *Service) List(ctx context.Context, tx pgx.Tx, clientID ids.ID) ([]Link, error) {
	if err := clientExists(ctx, tx, clientID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `
		SELECT s.id, s.kind, s.client_id, s.workout_session_id, coalesce(s.period_start, w.performed_on), s.created_at, s.expires_at`+
		openLink+` AND s.client_id = $1 AND s.expires_at > $2
		 ORDER BY s.created_at DESC, s.id DESC`, clientID, s.clock.Now())
	if err != nil {
		return nil, errs.Internal(err, "list share links")
	}
	defer rows.Close()
	out := []Link{}
	for rows.Next() {
		var l Link
		var day time.Time
		if err := rows.Scan(&l.ID, &l.Kind, &l.ClientID, &l.WorkoutID, &day, &l.CreatedAt, &l.ExpiresAt); err != nil {
			return nil, errs.Internal(err, "read a share link")
		}
		l.Day = dates.Of(day)
		out = append(out, l)
	}
	return out, errs.Wrap(rows.Err(), "read share links")
}

// Revoke closes a link and empties the page behind it.
func (s *Service) Revoke(ctx context.Context, tx pgx.Tx, linkID ids.ID) error {
	tag, err := tx.Exec(ctx,
		`UPDATE share_links SET revoked_at = $2, payload = '{}' WHERE id = $1 AND revoked_at IS NULL`,
		linkID, s.clock.Now())
	if err != nil {
		return errs.Internal(err, "revoke share link")
	}
	if tag.RowsAffected() == 0 {
		return errs.NotFound("active share link")
	}
	return nil
}

// Open reads the page behind a token into dst.
//
// The token is resolved to identifiers first, on the raw pool because no
// tenant is known yet, and the page is then read inside a transaction bound to
// that tenant, so the ordinary policies apply to everything after the lookup.
// Whatever the reason it does not open, the answer is the same 404: telling
// expired from revoked from forged would confirm to a guesser that a token
// once existed.
//
// The language returned is the client's as it is now, not as it was when the
// link was made, so choosing one puts right the links already sent.
func (s *Service) Open(ctx context.Context, pool *db.Pool, kind Kind, token string, dst any) (pagelang.Lang, error) {
	var linkID, tenantID ids.ID
	err := pool.Raw().QueryRow(ctx,
		`SELECT share_link_id, tenant_id FROM share_link_lookup($1, $2, $3)`,
		sharetoken.Hash(token), kind, s.clock.Now()).Scan(&linkID, &tenantID)
	if err != nil {
		if db.IsNoRows(err) {
			return pagelang.English, errs.NotFound("shared page")
		}
		return pagelang.English, errs.Internal(err, "resolve share token")
	}
	lang := pagelang.English
	err = pool.InTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		var body []byte
		var clientID ids.ID
		if err := tx.QueryRow(ctx, `SELECT s.payload, s.client_id`+openLink+` AND s.id = $1`, linkID).Scan(&body, &clientID); err != nil {
			if db.IsNoRows(err) {
				return errs.NotFound("shared page")
			}
			return errs.Internal(err, "load shared page")
		}
		if err := json.Unmarshal(body, dst); err != nil {
			return errs.Internal(err, "decode shared page")
		}
		var err error
		lang, err = pagelang.ForClient(ctx, tx, clientID)
		return err
	})
	return lang, err
}

func clientExists(ctx context.Context, tx pgx.Tx, clientID ids.ID) error {
	var one int
	if err := tx.QueryRow(ctx, `SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, clientID).Scan(&one); err != nil {
		if db.IsNoRows(err) {
			return errs.NotFound("client")
		}
		return errs.Internal(err, "load client")
	}
	return nil
}

func loadHeading(ctx context.Context, tx pgx.Tx, clientID ids.ID, message string, units Units) (Heading, error) {
	h := Heading{Message: message, Units: units}
	var fullName string
	if err := tx.QueryRow(ctx, `
		SELECT t.name, c.full_name FROM clients c JOIN tenants t ON t.id = c.tenant_id
		 WHERE c.id = $1 AND c.deleted_at IS NULL`, clientID).Scan(&h.BusinessName, &fullName); err != nil {
		if db.IsNoRows(err) {
			return Heading{}, errs.NotFound("client")
		}
		return Heading{}, errs.Internal(err, "load who a page is for")
	}
	h.ClientFirstName = firstName(fullName)
	return h, nil
}
