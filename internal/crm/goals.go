package crm

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Goals are what a client is working towards — "lose 6 kg by 1 March",
// "squat 100 kg", "three sessions a week" — kept as records so the app can
// draw progress against them instead of a trainer rereading their notes.
//
// A goal stores its target, never its progress. Progress is read from the
// measurements, the lifting log and attendance whenever it is shown, so it can
// never disagree with them (20261005090000_client_goals.sql).

// GoalKind is what the client wants, in their words.
type GoalKind string

const (
	GoalLoseWeight       GoalKind = "lose_weight"
	GoalGainMuscle       GoalKind = "gain_muscle"
	GoalGetStronger      GoalKind = "get_stronger"
	GoalEndurance        GoalKind = "endurance"
	GoalMobility         GoalKind = "mobility"
	GoalRehab            GoalKind = "rehab"
	GoalGeneralHealth    GoalKind = "general_health"
	GoalSportPerformance GoalKind = "sport_performance"
	GoalCustom           GoalKind = "custom"
)

// Valid reports whether the kind is one the system recognises.
func (k GoalKind) Valid() bool {
	switch k {
	case GoalLoseWeight, GoalGainMuscle, GoalGetStronger, GoalEndurance, GoalMobility,
		GoalRehab, GoalGeneralHealth, GoalSportPerformance, GoalCustom:
		return true
	}
	return false
}

// GoalMetric is what a goal is measured by, and so the unit of its values.
type GoalMetric string

const (
	// MetricBodyWeight is grams.
	MetricBodyWeight GoalMetric = "body_weight"
	// MetricBodyFat is basis points, as biometric_entries stores it.
	MetricBodyFat GoalMetric = "body_fat"
	// MetricLift1RM is grams of estimated one-rep max on ExerciseID.
	MetricLift1RM GoalMetric = "lift_1rm"
	// MetricSessionsPerWeek is a count.
	MetricSessionsPerWeek GoalMetric = "sessions_per_week"
	// MetricCircumference is millimetres at Site.
	MetricCircumference GoalMetric = "circumference"
	// MetricDistanceTime is seconds to cover DistanceMetres.
	MetricDistanceTime GoalMetric = "distance_time"
	// MetricCustom is whole numbers of CustomUnit.
	MetricCustom GoalMetric = "custom"
)

// Valid reports whether the metric is one the system recognises.
func (m GoalMetric) Valid() bool {
	switch m {
	case MetricBodyWeight, MetricBodyFat, MetricLift1RM, MetricSessionsPerWeek,
		MetricCircumference, MetricDistanceTime, MetricCustom:
		return true
	}
	return false
}

// GoalStatus is where a goal stands.
type GoalStatus string

const (
	GoalActive    GoalStatus = "active"
	GoalAchieved  GoalStatus = "achieved"
	GoalAbandoned GoalStatus = "abandoned"
)

// Valid reports whether the status is one the system recognises.
func (s GoalStatus) Valid() bool {
	return s == GoalActive || s == GoalAchieved || s == GoalAbandoned
}

// Goal is one target a client is working towards.
type Goal struct {
	ID       ids.ID     `json:"id"`
	ClientID ids.ID     `json:"client_id"`
	Kind     GoalKind   `json:"kind"`
	Metric   GoalMetric `json:"metric"`
	// Direction is "increase" or "decrease": which way is better.
	Direction      string      `json:"direction"`
	Title          string      `json:"title"`
	ExerciseID     *ids.ID     `json:"exercise_id"`
	Site           *string     `json:"site"`
	DistanceMetres *int32      `json:"distance_metres"`
	CustomUnit     string      `json:"custom_unit"`
	BaselineValue  *int64      `json:"baseline_value"`
	TargetValue    *int64      `json:"target_value"`
	CurrentValue   *int64      `json:"current_value"`
	CurrentOn      *dates.Date `json:"current_on"`
	StartsOn       dates.Date  `json:"starts_on"`
	TargetDate     *dates.Date `json:"target_date"`
	Status         GoalStatus  `json:"status"`
	AchievedAt     *time.Time  `json:"achieved_at"`
	Notes          string      `json:"notes"`
	CreatedAt      time.Time   `json:"created_at"`
	UpdatedAt      time.Time   `json:"updated_at"`
	DeletedAt      *time.Time  `json:"deleted_at,omitempty"`
	ServerSeq      int64       `json:"server_seq"`
}

// GoalInput is a whole goal as the trainer last saved it.
//
// A save is an upsert of the whole document, last-write-wins (ADR 0004): the
// builder edits a goal as one form, and two devices editing the same goal
// should end on whichever the trainer touched last, not on a field-by-field
// blend neither of them wrote.
type GoalInput struct {
	// ID is the id the device minted offline, when there is one.
	ID             *ids.ID
	ClientID       ids.ID
	Kind           GoalKind
	Metric         GoalMetric
	Direction      string
	Title          string
	ExerciseID     *ids.ID
	Site           *string
	DistanceMetres *int32
	CustomUnit     string
	BaselineValue  *int64
	TargetValue    *int64
	CurrentValue   *int64
	CurrentOn      *time.Time
	StartsOn       time.Time
	TargetDate     *time.Time
	Notes          string
	// Status applies only when the goal is new; afterwards status moves
	// through SetGoalStatus, so an edit from a device that has not seen the
	// goal marked achieved cannot quietly reopen it.
	Status GoalStatus
	// Deleted removes the goal (a soft delete, so devices hear about it).
	Deleted bool
}

const goalColumns = `id, client_id, kind, metric, direction, title, exercise_id, site,
	distance_metres, custom_unit, baseline_value, target_value, current_value, current_on,
	starts_on, target_date, status, achieved_at, notes, created_at, updated_at, deleted_at, server_seq`

func scanGoal(row pgx.Row) (Goal, error) {
	var g Goal
	var startsOn time.Time
	var currentOn, targetDate *time.Time
	err := row.Scan(&g.ID, &g.ClientID, &g.Kind, &g.Metric, &g.Direction, &g.Title, &g.ExerciseID,
		&g.Site, &g.DistanceMetres, &g.CustomUnit, &g.BaselineValue, &g.TargetValue, &g.CurrentValue,
		&currentOn, &startsOn, &targetDate, &g.Status, &g.AchievedAt, &g.Notes,
		&g.CreatedAt, &g.UpdatedAt, &g.DeletedAt, &g.ServerSeq)
	if err != nil {
		return Goal{}, err
	}
	g.StartsOn = dates.Of(startsOn)
	g.CurrentOn = datePtr(currentOn)
	g.TargetDate = datePtr(targetDate)
	return g, nil
}

func datePtr(t *time.Time) *dates.Date {
	if t == nil {
		return nil
	}
	d := dates.Of(*t)
	return &d
}

func dayOf(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// SaveGoal creates a goal or replaces one the trainer edited.
func (s *Service) SaveGoal(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in GoalInput) (Goal, error) {
	// A removal, or any save of a goal already removed, settles nothing but
	// the removal. Removal is final: a save queued on a device that had not
	// heard of it must not bring the goal back (as an edit cannot reopen an
	// achieved one), and removing a goal must not depend on the rest of the
	// document still passing today's checks.
	if in.ID != nil {
		existing, err := s.getGoal(ctx, tx, *in.ID, true)
		switch {
		case err == nil && existing.ClientID == in.ClientID && (in.Deleted || existing.DeletedAt != nil):
			if existing.DeletedAt != nil {
				return existing, nil
			}
			return s.removeGoal(ctx, tx, existing.ID)
		case err != nil && errs.KindOf(err) != errs.KindNotFound:
			return Goal{}, err
		}
	}

	if err := s.normaliseGoal(&in); err != nil {
		return Goal{}, err
	}

	// Under row-level security, so a client id from another practice reads
	// as missing rather than being referenced by this practice's goal.
	if err := requireVisible(ctx, tx,
		`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, in.ClientID, "client"); err != nil {
		return Goal{}, err
	}
	if in.ExerciseID != nil {
		if err := requireVisible(ctx, tx,
			`SELECT 1 FROM exercises WHERE id = $1`, *in.ExerciseID, "exercise"); err != nil {
			return Goal{}, errs.Invalid(errs.CodeValidation, "the lift for this goal is not in this practice's library").
				WithField("exercise_id", "must be an exercise in your library")
		}
	}

	id := db.ResolveID(in.ID)
	if in.ID != nil {
		existing, err := s.getGoal(ctx, tx, id, true)
		switch {
		case err == nil:
			if existing.ClientID != in.ClientID {
				return Goal{}, errs.Invalid(errs.CodeValidation, "a goal belongs to one client and cannot be moved").
					WithField("client_id", "must be the goal's own client")
			}
			return s.updateGoal(ctx, tx, id, in)
		case errs.KindOf(err) != errs.KindNotFound:
			return Goal{}, err
		}
	}

	status := in.Status
	if status == "" {
		status = GoalActive
	}
	var achievedAt *time.Time
	if status == GoalAchieved {
		now := s.clock.Now()
		achievedAt = &now
	}
	var deletedAt *time.Time
	if in.Deleted {
		now := s.clock.Now()
		deletedAt = &now
	}

	row := tx.QueryRow(ctx, `
		INSERT INTO client_goals
			(id, tenant_id, client_id, kind, metric, direction, title, exercise_id, site,
			 distance_metres, custom_unit, baseline_value, target_value, current_value, current_on,
			 starts_on, target_date, status, achieved_at, notes, deleted_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
		ON CONFLICT (id) DO NOTHING
		RETURNING `+goalColumns,
		id, tenantID, in.ClientID, in.Kind, in.Metric, in.Direction, in.Title, in.ExerciseID, in.Site,
		in.DistanceMetres, in.CustomUnit, in.BaselineValue, in.TargetValue, in.CurrentValue, in.CurrentOn,
		in.StartsOn, in.TargetDate, status, achievedAt, in.Notes, deletedAt)
	g, err := scanGoal(row)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		// The id exists but row-level security hid it a moment ago: it is
		// another practice's.
		return Goal{}, db.ErrIDTakenElsewhere("goal")
	case db.IsForeignKeyViolation(err):
		return Goal{}, errs.NotFound("client")
	case err != nil:
		return Goal{}, errs.Internal(err, "save goal")
	}
	return g, nil
}

func (s *Service) updateGoal(ctx context.Context, tx pgx.Tx, id ids.ID, in GoalInput) (Goal, error) {
	g, err := scanGoal(tx.QueryRow(ctx, `
		UPDATE client_goals SET
			kind = $2, metric = $3, direction = $4, title = $5, exercise_id = $6, site = $7,
			distance_metres = $8, custom_unit = $9, baseline_value = $10, target_value = $11,
			current_value = $12, current_on = $13, starts_on = $14, target_date = $15, notes = $16,
			deleted_at = CASE WHEN $17 THEN coalesce(deleted_at, $18) ELSE deleted_at END
		 WHERE id = $1
		RETURNING `+goalColumns,
		id, in.Kind, in.Metric, in.Direction, in.Title, in.ExerciseID, in.Site,
		in.DistanceMetres, in.CustomUnit, in.BaselineValue, in.TargetValue,
		in.CurrentValue, in.CurrentOn, in.StartsOn, in.TargetDate, in.Notes,
		in.Deleted, s.clock.Now()))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Goal{}, errs.NotFound("goal")
		}
		if db.IsCheckViolation(err, "") {
			return Goal{}, errs.Invalid(errs.CodeValidation, "the goal's dates or values do not fit together")
		}
		return Goal{}, errs.Internal(err, "update goal")
	}
	return g, nil
}

// SetGoalStatus marks a goal achieved, abandoned, or active again.
//
// Achieving keeps the moment it was first achieved: marking it a second time
// (a replay, or a second device) does not move the date of the celebration.
// achievedAt is when the trainer marked it (an offline device syncs later);
// nil means now, and a moment in the future (a fast device clock) is now.
func (s *Service) SetGoalStatus(ctx context.Context, tx pgx.Tx, goalID ids.ID, status GoalStatus, achievedAt *time.Time) (Goal, error) {
	if !status.Valid() {
		return Goal{}, errs.Invalid(errs.CodeValidation, "unknown goal status %q", status).
			WithField("status", "must be active, achieved or abandoned")
	}
	at := s.clock.Now()
	if achievedAt != nil && !achievedAt.IsZero() && achievedAt.Before(at) {
		at = *achievedAt
	}
	g, err := scanGoal(tx.QueryRow(ctx, `
		UPDATE client_goals SET
			status = $2,
			achieved_at = CASE WHEN $2 = 'achieved' THEN coalesce(achieved_at, $3) ELSE NULL END
		 WHERE id = $1 AND deleted_at IS NULL
		RETURNING `+goalColumns, goalID, string(status), at))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Goal{}, errs.NotFound("goal")
		}
		return Goal{}, errs.Internal(err, "set goal status")
	}
	return g, nil
}

// DeleteGoal removes a goal entered by mistake.
func (s *Service) DeleteGoal(ctx context.Context, tx pgx.Tx, goalID ids.ID) error {
	_, err := s.removeGoal(ctx, tx, goalID)
	return err
}

func (s *Service) removeGoal(ctx context.Context, tx pgx.Tx, goalID ids.ID) (Goal, error) {
	g, err := scanGoal(tx.QueryRow(ctx, `
		UPDATE client_goals SET deleted_at = $2 WHERE id = $1 AND deleted_at IS NULL
		RETURNING `+goalColumns, goalID, s.clock.Now()))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Goal{}, errs.NotFound("goal")
		}
		return Goal{}, errs.Internal(err, "delete goal")
	}
	return g, nil
}

// GoalsFor lists a client's goals: the live ones first, nearest deadline
// first, then the achieved and abandoned ones as a record.
func (s *Service) GoalsFor(ctx context.Context, tx pgx.Tx, clientID ids.ID) ([]Goal, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+goalColumns+`
		  FROM client_goals
		 WHERE client_id = $1 AND deleted_at IS NULL
		 ORDER BY (status = 'active') DESC, target_date NULLS LAST, created_at`, clientID)
	if err != nil {
		return nil, errs.Internal(err, "list goals")
	}
	defer rows.Close()
	out := []Goal{}
	for rows.Next() {
		g, err := scanGoal(rows)
		if err != nil {
			return nil, errs.Internal(err, "scan goal")
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read goals")
	}
	return out, nil
}

// GetGoal reads one goal under row-level security.
func (s *Service) GetGoal(ctx context.Context, tx pgx.Tx, goalID ids.ID) (Goal, error) {
	return s.getGoal(ctx, tx, goalID, false)
}

func (s *Service) getGoal(ctx context.Context, tx pgx.Tx, goalID ids.ID, includeDeleted bool) (Goal, error) {
	g, err := scanGoal(tx.QueryRow(ctx, `
		SELECT `+goalColumns+` FROM client_goals
		 WHERE id = $1 AND ($2 OR deleted_at IS NULL)`, goalID, includeDeleted))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Goal{}, errs.NotFound("goal")
		}
		return Goal{}, errs.Internal(err, "read goal")
	}
	return g, nil
}

func requireVisible(ctx context.Context, tx pgx.Tx, query string, id ids.ID, what string) error {
	var one int
	if err := tx.QueryRow(ctx, query, id).Scan(&one); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errs.NotFound("%s", what)
		}
		return errs.Internal(err, "read %s", what)
	}
	return nil
}

// valueRange is what a believable value looks like for each metric. The
// bounds are generous; they exist to catch a unit slip (kilograms typed into
// a grams field) before it becomes a progress bar nobody can explain.
var valueRange = map[GoalMetric][2]int64{
	MetricBodyWeight:      {1, 500_000},       // up to 500 kg
	MetricBodyFat:         {0, 10_000},        // 0–100%
	MetricLift1RM:         {1, 1_000_000},     // up to 1000 kg
	MetricSessionsPerWeek: {0, 14},            // twice a day, every day
	MetricCircumference:   {1, 3_000},         // up to 3 m
	MetricDistanceTime:    {1, 7 * 24 * 3600}, // up to a week
	MetricCustom:          {-1_000_000_000, 1_000_000_000},
}

// normaliseGoal checks a goal and fills in what can be inferred, so every
// stored goal is complete enough to draw.
func (s *Service) normaliseGoal(in *GoalInput) error {
	if !in.Kind.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown goal kind %q", in.Kind).
			WithField("kind", "must be one of the goal kinds")
	}
	if !in.Metric.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown goal metric %q", in.Metric).
			WithField("metric", "must be one of the goal metrics")
	}
	if in.Status != "" && !in.Status.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown goal status %q", in.Status).
			WithField("status", "must be active, achieved or abandoned")
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || len([]rune(in.Title)) > 200 {
		return errs.Invalid(errs.CodeValidation, "a goal needs a title of up to 200 characters").
			WithField("title", "is required, up to 200 characters")
	}

	// Each metric keeps only the detail that belongs to it, so a goal
	// switched from a lift to body weight does not carry a stale lift along.
	if in.Metric != MetricLift1RM {
		in.ExerciseID = nil
	} else if in.ExerciseID == nil || *in.ExerciseID == ids.Nil {
		return errs.Invalid(errs.CodeValidation, "a strength goal needs its lift").
			WithField("exercise_id", "is required for a lift goal")
	}
	if in.Metric != MetricCircumference {
		in.Site = nil
	} else {
		site := strings.ToLower(strings.TrimSpace(derefString(in.Site)))
		if site == "" {
			return errs.Invalid(errs.CodeValidation, "a measurement goal needs the site measured").
				WithField("site", "is required for a circumference goal")
		}
		in.Site = &site
	}
	if in.Metric != MetricDistanceTime {
		in.DistanceMetres = nil
	} else if in.DistanceMetres == nil || *in.DistanceMetres <= 0 {
		return errs.Invalid(errs.CodeValidation, "a timed goal needs the distance it is timed over").
			WithField("distance_metres", "must be greater than zero")
	}
	if in.Metric != MetricCustom {
		in.CustomUnit = ""
	} else {
		in.CustomUnit = strings.TrimSpace(in.CustomUnit)
	}

	bounds := valueRange[in.Metric]
	for field, v := range map[string]*int64{
		"baseline_value": in.BaselineValue, "target_value": in.TargetValue, "current_value": in.CurrentValue,
	} {
		if v != nil && (*v < bounds[0] || *v > bounds[1]) {
			return errs.Invalid(errs.CodeValidation, "%s is outside what %s can be", field, in.Metric).
				WithField(field, "is out of range for this measure")
		}
	}
	if in.Metric == MetricSessionsPerWeek && in.TargetValue != nil && *in.TargetValue < 1 {
		return errs.Invalid(errs.CodeValidation, "a sessions-a-week goal needs at least one session").
			WithField("target_value", "must be at least 1")
	}

	// With both ends known, they say which way is better; a stated direction
	// that contradicts them would draw progress backwards.
	switch {
	case in.BaselineValue != nil && in.TargetValue != nil && *in.BaselineValue == *in.TargetValue &&
		in.Metric != MetricSessionsPerWeek:
		return errs.Invalid(errs.CodeValidation, "the target is the same as the starting point").
			WithField("target_value", "must differ from the baseline")
	case in.Metric == MetricSessionsPerWeek:
		in.Direction = "increase"
	case in.BaselineValue != nil && in.TargetValue != nil:
		if *in.TargetValue > *in.BaselineValue {
			in.Direction = "increase"
		} else {
			in.Direction = "decrease"
		}
	case in.Direction == "increase" || in.Direction == "decrease":
	case in.Direction == "":
		in.Direction = defaultDirection(in.Kind, in.Metric)
	default:
		return errs.Invalid(errs.CodeValidation, "unknown goal direction %q", in.Direction).
			WithField("direction", "must be increase or decrease")
	}

	if in.StartsOn.IsZero() {
		in.StartsOn = s.clock.Now()
	}
	in.StartsOn = dayOf(in.StartsOn)
	if in.TargetDate != nil {
		d := dayOf(*in.TargetDate)
		if d.Before(in.StartsOn) {
			return errs.Invalid(errs.CodeValidation, "the target date is before the goal starts").
				WithField("target_date", "must be on or after starts_on")
		}
		in.TargetDate = &d
	}
	if in.CurrentOn != nil {
		d := dayOf(*in.CurrentOn)
		in.CurrentOn = &d
	}
	if in.CurrentValue == nil {
		in.CurrentOn = nil
	} else if in.CurrentOn == nil {
		d := dayOf(s.clock.Now())
		in.CurrentOn = &d
	}
	return nil
}

// defaultDirection is which way is better when the goal does not say and
// there is no starting point yet to compare the target with.
func defaultDirection(kind GoalKind, metric GoalMetric) string {
	switch metric {
	case MetricBodyFat, MetricDistanceTime:
		return "decrease"
	case MetricBodyWeight, MetricCircumference:
		if kind == GoalLoseWeight {
			return "decrease"
		}
	}
	return "increase"
}

func derefString(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
