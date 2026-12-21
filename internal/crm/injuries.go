package crm

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// The injury log: where a client is hurt, how badly, where it stands, and
// what to keep them away from because of it.
//
// It is structured on purpose. A trainer needs "left knee, moderate, no
// squats or lunges" in front of them offline, on a gym floor, and the logger
// needs it as data to warn when today's programme loads the knee. So these
// fields sync in plaintext (ADR 0007), and the description is a short
// coaching note; diagnoses and medical history belong in the encrypted
// medical notes, which never leave the server (ADR 0003).

// InjuryStatus is where an injury stands.
type InjuryStatus string

const (
	InjuryActive     InjuryStatus = "active"
	InjuryRecovering InjuryStatus = "recovering"
	InjuryResolved   InjuryStatus = "resolved"
)

// Valid reports whether the status is one the system recognises.
func (s InjuryStatus) Valid() bool {
	return s == InjuryActive || s == InjuryRecovering || s == InjuryResolved
}

// Current reports whether the injury still limits training. A recovering
// injury still does: it is the stage at which loading it too soon sets it
// back.
func (s InjuryStatus) Current() bool {
	return s == InjuryActive || s == InjuryRecovering
}

// BodyAreas are the areas an injury can be recorded against. The list is
// coarse on purpose: it is what a trainer adapts a session around, not an
// anatomy chart, and a device can match it to movement patterns.
var BodyAreas = []string{
	"neck", "shoulder", "upper_back", "lower_back", "chest", "elbow",
	"wrist_hand", "abdomen", "hip", "groin", "hamstring", "quadriceps",
	"knee", "calf", "ankle_foot", "other",
}

// movementPatterns are the exercise categories an injury can rule out; they
// mirror the exercise_category enum.
var movementPatterns = []string{
	"squat", "hinge", "lunge", "horizontal_push", "vertical_push",
	"horizontal_pull", "vertical_pull", "carry", "core", "olympic",
	"conditioning", "mobility", "other",
}

// Injury is one entry in a client's injury log.
type Injury struct {
	ID               ids.ID       `json:"id"`
	ClientID         ids.ID       `json:"client_id"`
	BodyArea         string       `json:"body_area"`
	Side             string       `json:"side"`
	Title            string       `json:"title"`
	Description      string       `json:"description"`
	Severity         int16        `json:"severity"`
	Status           InjuryStatus `json:"status"`
	AvoidCategories  []string     `json:"avoid_categories"`
	AvoidExerciseIDs []ids.ID     `json:"avoid_exercise_ids"`
	OnsetOn          *dates.Date  `json:"onset_on"`
	ResolvedOn       *dates.Date  `json:"resolved_on"`
	CreatedAt        time.Time    `json:"created_at"`
	UpdatedAt        time.Time    `json:"updated_at"`
	DeletedAt        *time.Time   `json:"deleted_at,omitempty"`
	ServerSeq        int64        `json:"server_seq"`
}

// InjuryInput is an injury as the trainer last saved it: the whole record,
// last write wins (ADR 0004).
type InjuryInput struct {
	// ID is the id the device minted offline, when there is one.
	ID               *ids.ID
	ClientID         ids.ID
	BodyArea         string
	Side             string
	Title            string
	Description      string
	Severity         int16
	AvoidCategories  []string
	AvoidExerciseIDs []ids.ID
	OnsetOn          *time.Time
	// Status applies only when the injury is new. Afterwards it moves through
	// SetInjuryStatus, so an edit from a device that has not heard the injury
	// was resolved cannot quietly reopen it, and an edit from one that has
	// not heard it flared up again cannot quietly close it.
	Status InjuryStatus
	// ResolvedOn is the day a new injury entered as already resolved ended.
	ResolvedOn *time.Time
	// Deleted removes the injury (a soft delete, so devices hear about it).
	Deleted bool
}

const injuryColumns = `id, client_id, body_area, side, title, description, severity, status,
	avoid_categories, avoid_exercise_ids, onset_on, resolved_on,
	created_at, updated_at, deleted_at, server_seq`

func scanInjury(row pgx.Row) (Injury, error) {
	var in Injury
	var onset, resolved *time.Time
	err := row.Scan(&in.ID, &in.ClientID, &in.BodyArea, &in.Side, &in.Title, &in.Description,
		&in.Severity, &in.Status, &in.AvoidCategories, &in.AvoidExerciseIDs, &onset, &resolved,
		&in.CreatedAt, &in.UpdatedAt, &in.DeletedAt, &in.ServerSeq)
	if err != nil {
		return Injury{}, err
	}
	in.OnsetOn = datePtr(onset)
	in.ResolvedOn = datePtr(resolved)
	if in.AvoidCategories == nil {
		in.AvoidCategories = []string{}
	}
	if in.AvoidExerciseIDs == nil {
		in.AvoidExerciseIDs = []ids.ID{}
	}
	return in, nil
}

// SaveInjury records an injury or replaces one the trainer edited.
func (s *Service) SaveInjury(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in InjuryInput) (Injury, error) {
	// Removal settles nothing but the removal, and is final, as for goals: a
	// save queued on a device that had not heard of it must not bring the
	// injury back.
	var existing *Injury
	if in.ID != nil {
		found, err := s.getInjury(ctx, tx, *in.ID, true)
		switch {
		case err == nil:
			if found.ClientID != in.ClientID {
				return Injury{}, errs.Invalid(errs.CodeValidation, "an injury belongs to one client and cannot be moved").
					WithField("client_id", "must be the injury's own client")
			}
			if found.DeletedAt != nil {
				return found, nil
			}
			if in.Deleted {
				return s.removeInjury(ctx, tx, found.ID)
			}
			existing = &found
		case errs.KindOf(err) != errs.KindNotFound:
			return Injury{}, err
		}
	}

	if err := s.normaliseInjury(&in); err != nil {
		return Injury{}, err
	}
	if err := requireVisible(ctx, tx,
		`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, in.ClientID, "client"); err != nil {
		return Injury{}, err
	}
	if len(in.AvoidExerciseIDs) > 0 {
		var visible int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM exercises WHERE id = ANY($1)`,
			in.AvoidExerciseIDs).Scan(&visible); err != nil {
			return Injury{}, errs.Internal(err, "check exercises to avoid")
		}
		if visible != len(in.AvoidExerciseIDs) {
			return Injury{}, errs.Invalid(errs.CodeValidation, "an exercise to avoid is not in this practice's library").
				WithField("avoid_exercise_ids", "must be exercises in your library")
		}
	}

	if existing != nil {
		return s.updateInjury(ctx, tx, existing.ID, in)
	}

	status := in.Status
	if status == "" {
		status = InjuryActive
	}
	var resolvedOn *time.Time
	if status == InjuryResolved {
		day := dayOf(s.clock.Now())
		if in.ResolvedOn != nil {
			day = s.notAfterToday(*in.ResolvedOn)
		}
		if in.OnsetOn != nil && day.Before(*in.OnsetOn) {
			day = *in.OnsetOn
		}
		resolvedOn = &day
	}
	var deletedAt *time.Time
	if in.Deleted {
		now := s.clock.Now()
		deletedAt = &now
	}

	id := db.ResolveID(in.ID)
	row := tx.QueryRow(ctx, `
		INSERT INTO client_injuries
			(id, tenant_id, client_id, body_area, side, title, description, severity, status,
			 avoid_categories, avoid_exercise_ids, onset_on, resolved_on, deleted_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		ON CONFLICT (id) DO NOTHING
		RETURNING `+injuryColumns,
		id, tenantID, in.ClientID, in.BodyArea, in.Side, in.Title, in.Description, in.Severity,
		string(status), in.AvoidCategories, in.AvoidExerciseIDs, in.OnsetOn, resolvedOn, deletedAt)
	out, err := scanInjury(row)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		// The id exists but row-level security hid it a moment ago: it is
		// another practice's.
		return Injury{}, db.ErrIDTakenElsewhere("injury")
	case db.IsForeignKeyViolation(err):
		return Injury{}, errs.NotFound("client")
	case db.IsCheckViolation(err, ""):
		return Injury{}, errs.Invalid(errs.CodeValidation, "the injury's dates do not fit together")
	case err != nil:
		return Injury{}, errs.Internal(err, "save injury")
	}
	return out, nil
}

func (s *Service) updateInjury(ctx context.Context, tx pgx.Tx, id ids.ID, in InjuryInput) (Injury, error) {
	out, err := scanInjury(tx.QueryRow(ctx, `
		UPDATE client_injuries SET
			body_area = $2, side = $3, title = $4, description = $5, severity = $6,
			avoid_categories = $7, avoid_exercise_ids = $8, onset_on = $9
		 WHERE id = $1 AND deleted_at IS NULL
		RETURNING `+injuryColumns,
		id, in.BodyArea, in.Side, in.Title, in.Description, in.Severity,
		in.AvoidCategories, in.AvoidExerciseIDs, in.OnsetOn))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Injury{}, errs.NotFound("injury")
		}
		if db.IsCheckViolation(err, "") {
			return Injury{}, errs.Invalid(errs.CodeValidation, "the injury started after it was resolved").
				WithField("onset_on", "must be on or before resolved_on")
		}
		return Injury{}, errs.Internal(err, "update injury")
	}
	return out, nil
}

// SetInjuryStatus moves an injury between active, recovering and resolved.
//
// on is the day it was resolved, when it is resolved; nil means today, and
// a day before the injury started is the day it started. Resolving it twice
// keeps the first day, so a replay or a second device does not move it.
func (s *Service) SetInjuryStatus(ctx context.Context, tx pgx.Tx, injuryID ids.ID, status InjuryStatus, on *time.Time) (Injury, error) {
	if !status.Valid() {
		return Injury{}, errs.Invalid(errs.CodeValidation, "unknown injury status %q", status).
			WithField("status", "must be active, recovering or resolved")
	}
	day := dayOf(s.clock.Now())
	if on != nil && !on.IsZero() {
		day = s.notAfterToday(*on)
	}
	out, err := scanInjury(tx.QueryRow(ctx, `
		UPDATE client_injuries SET
			status = $2,
			resolved_on = CASE WHEN $2 = 'resolved'
			                   THEN coalesce(resolved_on, greatest($3::date, coalesce(onset_on, $3::date)))
			                   ELSE NULL END
		 WHERE id = $1 AND deleted_at IS NULL
		RETURNING `+injuryColumns, injuryID, string(status), day))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Injury{}, errs.NotFound("injury")
		}
		return Injury{}, errs.Internal(err, "set injury status")
	}
	return out, nil
}

// DeleteInjury removes an injury entered by mistake. A healed injury is
// resolved instead, and stays in the log as history.
func (s *Service) DeleteInjury(ctx context.Context, tx pgx.Tx, injuryID ids.ID) error {
	_, err := s.removeInjury(ctx, tx, injuryID)
	return err
}

func (s *Service) removeInjury(ctx context.Context, tx pgx.Tx, injuryID ids.ID) (Injury, error) {
	out, err := scanInjury(tx.QueryRow(ctx, `
		UPDATE client_injuries SET deleted_at = $2 WHERE id = $1 AND deleted_at IS NULL
		RETURNING `+injuryColumns, injuryID, s.clock.Now()))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Injury{}, errs.NotFound("injury")
		}
		return Injury{}, errs.Internal(err, "delete injury")
	}
	return out, nil
}

// InjuriesFor lists a client's injuries: current ones first, the most severe
// first, then the resolved ones as history.
func (s *Service) InjuriesFor(ctx context.Context, tx pgx.Tx, clientID ids.ID) ([]Injury, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+injuryColumns+` FROM client_injuries
		 WHERE client_id = $1 AND deleted_at IS NULL
		 ORDER BY (status <> 'resolved') DESC, severity DESC, onset_on DESC NULLS LAST, created_at DESC`,
		clientID)
	if err != nil {
		return nil, errs.Internal(err, "list injuries")
	}
	defer rows.Close()
	out := []Injury{}
	for rows.Next() {
		in, err := scanInjury(rows)
		if err != nil {
			return nil, errs.Internal(err, "scan injury")
		}
		out = append(out, in)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read injuries")
	}
	return out, nil
}

// GetInjury reads one injury under row-level security.
func (s *Service) GetInjury(ctx context.Context, tx pgx.Tx, injuryID ids.ID) (Injury, error) {
	return s.getInjury(ctx, tx, injuryID, false)
}

func (s *Service) getInjury(ctx context.Context, tx pgx.Tx, injuryID ids.ID, includeDeleted bool) (Injury, error) {
	out, err := scanInjury(tx.QueryRow(ctx, `
		SELECT `+injuryColumns+` FROM client_injuries
		 WHERE id = $1 AND ($2 OR deleted_at IS NULL)`, injuryID, includeDeleted))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Injury{}, errs.NotFound("injury")
		}
		return Injury{}, errs.Internal(err, "read injury")
	}
	return out, nil
}

// latestToday is the latest calendar day it is anywhere on earth (UTC+14).
//
// Devices send the trainer's own date. The server's clock is UTC, so for the
// first hours of a day in the Gulf "today" there is already tomorrow here,
// and holding it to the UTC day would refuse an injury logged at 1 am.
func (s *Service) latestToday() time.Time {
	return dayOf(s.clock.Now().UTC().Add(14 * time.Hour))
}

// notAfterToday is the day t names, or the server's today when that day has
// not begun anywhere yet.
func (s *Service) notAfterToday(t time.Time) time.Time {
	if day := dayOf(t); !day.After(s.latestToday()) {
		return day
	}
	return dayOf(s.clock.Now())
}

// normaliseInjury checks an injury and puts it in its stored form.
func (s *Service) normaliseInjury(in *InjuryInput) error {
	in.BodyArea = strings.ToLower(strings.TrimSpace(in.BodyArea))
	if !slices.Contains(BodyAreas, in.BodyArea) {
		return errs.Invalid(errs.CodeValidation, "unknown body area %q", in.BodyArea).
			WithField("body_area", "must be one of the body areas")
	}
	if in.Side == "" {
		in.Side = "none"
	}
	switch in.Side {
	case "left", "right", "both", "none":
	default:
		return errs.Invalid(errs.CodeValidation, "unknown side %q", in.Side).
			WithField("side", "must be left, right, both or none")
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || len([]rune(in.Title)) > 120 {
		return errs.Invalid(errs.CodeValidation, "an injury needs a short name, up to 120 characters").
			WithField("title", "is required, up to 120 characters")
	}
	in.Description = strings.TrimSpace(in.Description)
	if len([]rune(in.Description)) > 1000 {
		return errs.Invalid(errs.CodeValidation,
			"the injury note is limited to 1000 characters; medical history belongs in the medical notes").
			WithField("description", "up to 1000 characters")
	}
	if in.Severity == 0 {
		in.Severity = 1
	}
	if in.Severity < 1 || in.Severity > 3 {
		return errs.Invalid(errs.CodeValidation, "severity is 1 (mild), 2 (moderate) or 3 (severe)").
			WithField("severity", "must be 1, 2 or 3")
	}
	if in.Status != "" && !in.Status.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown injury status %q", in.Status).
			WithField("status", "must be active, recovering or resolved")
	}

	// Sorted and unique, so the same choice saved from two devices is the
	// same row and a replay changes nothing.
	categories := make([]string, 0, len(in.AvoidCategories))
	for _, c := range in.AvoidCategories {
		c = strings.ToLower(strings.TrimSpace(c))
		if !slices.Contains(movementPatterns, c) {
			return errs.Invalid(errs.CodeValidation, "unknown movement pattern %q", c).
				WithField("avoid_categories", "must be exercise categories")
		}
		categories = append(categories, c)
	}
	slices.Sort(categories)
	in.AvoidCategories = slices.Compact(categories)

	// Never nil: a nil slice is NULL to the database, and the column is a
	// list that may be empty, not one that may be missing.
	exercises := append([]ids.ID{}, in.AvoidExerciseIDs...)
	exercises = slices.DeleteFunc(exercises, func(id ids.ID) bool { return id == ids.Nil })
	slices.SortFunc(exercises, func(a, b ids.ID) int { return strings.Compare(a.String(), b.String()) })
	in.AvoidExerciseIDs = slices.Compact(exercises)
	if len(in.AvoidExerciseIDs) > 100 {
		return errs.Invalid(errs.CodeValidation, "at most 100 exercises can be listed to avoid").
			WithField("avoid_exercise_ids", "up to 100")
	}

	if in.OnsetOn != nil {
		d := dayOf(*in.OnsetOn)
		if d.After(s.latestToday()) {
			return errs.Invalid(errs.CodeValidation, "an injury cannot start in the future").
				WithField("onset_on", "must not be after today")
		}
		in.OnsetOn = &d
	}
	return nil
}
