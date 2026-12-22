package shares

import (
	"context"
	"maps"
	"math"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// sites are the everyday circumferences, in the order the page lists them. A
// trainer's own sites follow, by name.
var sites = []string{"waist", "hips", "chest", "arm", "thigh"}

// buildReport reads one client's month, up to `to`, into what its page shows.
//
// Every figure is as it stood at the end of the period: a report for October
// sent in December must not show November's weigh-in as October's result.
func buildReport(ctx context.Context, tx pgx.Tx, clientID ids.ID, from, to time.Time, complete bool,
	loc *time.Location, in ReportInput,
) (Report, error) {
	heading, err := loadHeading(ctx, tx, clientID, in.Message, in.Units)
	if err != nil {
		return Report{}, err
	}
	r := Report{
		Heading: heading, From: dates.Of(from), To: dates.Of(to), Complete: complete,
		Goals: []ReportGoal{}, Measurements: []Measurement{},
	}

	attended, counted, err := loadAttendance(ctx, tx, clientID, loc)
	if err != nil {
		return Report{}, err
	}
	r.Attendance = Attendance{Attended: within(attended, from, to), Counted: within(counted, from, to)}

	if err := tx.QueryRow(ctx, `
		SELECT count(DISTINCT ws.id), count(sl.id), coalesce(sum(sl.reps::bigint * sl.load_grams), 0)::bigint
		  FROM workout_sessions ws
		  LEFT JOIN set_logs sl ON sl.workout_session_id = ws.id AND sl.deleted_at IS NULL
		       AND sl.completed AND NOT sl.is_warmup
		 WHERE ws.client_id = $1 AND ws.deleted_at IS NULL AND ws.status = 'completed'
		   AND ws.performed_on BETWEEN $2 AND $3`, clientID, from, to).
		Scan(&r.Training.Workouts, &r.Training.Sets, &r.Training.VolumeGrams); err != nil {
		return Report{}, errs.Internal(err, "load training totals")
	}

	lifts, err := loadLifts(ctx, tx, clientID, to)
	if err != nil {
		return Report{}, err
	}
	split := 0
	for split < len(lifts) && lifts[split].on.Before(from) {
		split++
	}
	r.Records = records(lifts[:split], lifts[split:])

	readings, err := loadReadings(ctx, tx, clientID, to)
	if err != nil {
		return Report{}, err
	}
	if in.IncludeMeasurements {
		r.Measurements = measurements(readings, from)
	}

	trained, err := loadWorkoutDays(ctx, tx, clientID, to)
	if err != nil {
		return Report{}, err
	}
	trained = append(trained, attended...)
	goals, err := loadGoals(ctx, tx, clientID, from, to, loc)
	if err != nil {
		return Report{}, err
	}
	for _, g := range goals {
		// A body goal says what the scale says, so it goes with it.
		if g.isBody() && !in.IncludeMeasurements {
			continue
		}
		r.Goals = append(r.Goals, g.standing(readings, lifts, trained, to))
	}
	return r, nil
}

func within(days []time.Time, from, to time.Time) int {
	n := 0
	for _, d := range days {
		if !d.Before(from) && !d.After(to) {
			n++
		}
	}
	return n
}

// loadAttendance returns the practice-local day of every session attended, and
// of every one that counted.
func loadAttendance(ctx context.Context, tx pgx.Tx, clientID ids.ID, loc *time.Location) (attended, counted []time.Time, err error) {
	rows, err := tx.Query(ctx, `
		SELECT s.starts_at, sa.status = 'completed'
		  FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
		 WHERE sa.client_id = $1 AND sa.status IN ('completed', 'no_show', 'late_cancel')`, clientID)
	if err != nil {
		return nil, nil, errs.Internal(err, "load attendance")
	}
	defer rows.Close()
	for rows.Next() {
		var at time.Time
		var came bool
		if err := rows.Scan(&at, &came); err != nil {
			return nil, nil, errs.Internal(err, "read attendance")
		}
		day := dates.Of(at.In(loc)).Time()
		counted = append(counted, day)
		if came {
			attended = append(attended, day)
		}
	}
	return attended, counted, errs.Wrap(rows.Err(), "read attendance")
}

func loadWorkoutDays(ctx context.Context, tx pgx.Tx, clientID ids.ID, until time.Time) ([]time.Time, error) {
	rows, err := tx.Query(ctx, `
		SELECT DISTINCT performed_on FROM workout_sessions
		 WHERE client_id = $1 AND deleted_at IS NULL AND status = 'completed' AND performed_on <= $2`, clientID, until)
	if err != nil {
		return nil, errs.Internal(err, "load workout days")
	}
	days, err := pgx.CollectRows(rows, pgx.RowTo[time.Time])
	return days, errs.Wrap(err, "read workout days")
}

// reading is one weigh-in or tape measurement.
type reading struct {
	on     time.Time
	weight *int32
	fat    *int32
	sites  map[string]int32
}

func (r reading) value(metric, site string) *int32 {
	switch metric {
	case "body_weight":
		return r.weight
	case "body_fat":
		return r.fat
	default:
		if mm, ok := r.sites[site]; ok && mm > 0 {
			return &mm
		}
		return nil
	}
}

func loadReadings(ctx context.Context, tx pgx.Tx, clientID ids.ID, until time.Time) ([]reading, error) {
	rows, err := tx.Query(ctx, `
		SELECT measured_on, weight_grams, body_fat_bp, circumferences
		  FROM biometric_entries
		 WHERE client_id = $1 AND deleted_at IS NULL AND measured_on <= $2
		 ORDER BY measured_on, id`, clientID, until)
	if err != nil {
		return nil, errs.Internal(err, "load measurements")
	}
	defer rows.Close()
	var out []reading
	for rows.Next() {
		var r reading
		if err := rows.Scan(&r.on, &r.weight, &r.fat, &r.sites); err != nil {
			return nil, errs.Internal(err, "read a measurement")
		}
		out = append(out, r)
	}
	return out, errs.Wrap(rows.Err(), "read measurements")
}

// measurements is how each measure moved over the period. One with no reading
// in the period is left out: there is nothing new to say about it.
func measurements(readings []reading, from time.Time) []Measurement {
	out := []Measurement{}
	add := func(metric, site string) {
		var start, end *reading
		for i := range readings {
			r := &readings[i]
			if r.value(metric, site) == nil {
				continue
			}
			if start == nil || r.on.Before(from) {
				start = r
			}
			end = r
		}
		if end == nil || end.on.Before(from) {
			return
		}
		m := Measurement{Metric: metric, To: *end.value(metric, site), ToOn: dates.Of(end.on)}
		if site != "" {
			m.Site = &site
		}
		if start != end {
			on := dates.Of(start.on)
			m.From, m.FromOn = start.value(metric, site), &on
		}
		out = append(out, m)
	}
	add("body_weight", "")
	add("body_fat", "")
	for _, s := range append(slices.Clone(sites), ownSites(readings)...) {
		add("circumference", s)
	}
	return out
}

// ownSites are the places a trainer measures beyond the everyday five.
func ownSites(readings []reading) []string {
	found := map[string]bool{}
	for _, r := range readings {
		for site := range r.sites {
			if !slices.Contains(sites, site) {
				found[site] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(found))
}

// goal is a goal as stored, before it is measured against the log.
type goal struct {
	title, metric, direction, customUnit string
	exerciseID, exercise, site           *string
	distance                             *int32
	baseline, target, current            *int64
	currentOn, targetDate, achievedOn    *time.Time
	startsOn                             time.Time
}

func (g goal) isBody() bool {
	return g.metric == "body_weight" || g.metric == "body_fat" || g.metric == "circumference"
}

// loadGoals returns the goals the client was working towards in the period:
// those still active, and those achieved in it or since. Given-up goals are
// not a month's news, and one achieved before the period belongs to an earlier
// report. A goal about coming back from an injury is left out whatever it is
// called: that someone is injured is medical, and the page holds nothing that is.
func loadGoals(ctx context.Context, tx pgx.Tx, clientID ids.ID, from, to time.Time, loc *time.Location) ([]goal, error) {
	rows, err := tx.Query(ctx, `
		SELECT g.title, g.metric, g.direction, g.custom_unit, g.exercise_id::text, e.name, g.site, g.distance_metres,
		       g.baseline_value, g.target_value, g.current_value, g.current_on, g.target_date, g.starts_on, g.achieved_at
		  FROM client_goals g LEFT JOIN exercises e ON e.id = g.exercise_id
		 WHERE g.client_id = $1 AND g.deleted_at IS NULL AND g.status IN ('active', 'achieved')
		   AND g.kind <> 'rehab' AND g.starts_on <= $2
		 ORDER BY g.starts_on, g.id`, clientID, to)
	if err != nil {
		return nil, errs.Internal(err, "load goals")
	}
	defer rows.Close()
	var out []goal
	for rows.Next() {
		var g goal
		var achievedAt *time.Time
		if err := rows.Scan(&g.title, &g.metric, &g.direction, &g.customUnit, &g.exerciseID, &g.exercise, &g.site, &g.distance,
			&g.baseline, &g.target, &g.current, &g.currentOn, &g.targetDate, &g.startsOn, &achievedAt); err != nil {
			return nil, errs.Internal(err, "read a goal")
		}
		if achievedAt != nil {
			day := dates.Of(achievedAt.In(loc)).Time()
			if day.Before(from) {
				continue
			}
			if !day.After(to) {
				g.achievedOn = &day
			}
		}
		out = append(out, g)
	}
	return out, errs.Wrap(rows.Err(), "read goals")
}

// standing measures a goal at the end of the period, by the rules the app's
// goal card uses (app/src/features/goals.ts).
func (g goal) standing(readings []reading, lifts []lift, trained []time.Time, to time.Time) ReportGoal {
	var start, current *float64
	switch {
	case g.isBody():
		site := ""
		if g.site != nil {
			site = *g.site
		}
		for _, r := range readings {
			v := r.value(g.metric, site)
			if v == nil {
				continue
			}
			f := float64(*v)
			// The last reading on or before the start, or the first after it
			// when the goal was set before the first weigh-in.
			if start == nil || !r.on.After(g.startsOn) {
				start = &f
			}
			current = &f
		}
	case g.metric == "lift_1rm":
		for _, l := range lifts {
			if g.exerciseID == nil || l.exercise != *g.exerciseID {
				continue
			}
			est := float64(e1rm(l.loadGrams, l.reps))
			if l.on.Before(g.startsOn) && (start == nil || est > *start) {
				start = &est
			}
			if current == nil || est > *current {
				current = &est
			}
		}
	case g.metric == "sessions_per_week":
		rate := sessionsPerWeek(trained, g.startsOn, to)
		current = &rate
	default:
		// Only the latest typed result is kept, so one typed after the period
		// says nothing about where the goal stood then.
		if g.current != nil && (g.currentOn == nil || !g.currentOn.After(to)) {
			f := float64(*g.current)
			current = &f
		}
	}
	// A starting point the trainer typed is the one that stands.
	if g.baseline != nil {
		f := float64(*g.baseline)
		start = &f
	}
	var target *float64
	if g.target != nil {
		f := float64(*g.target)
		target = &f
	}

	out := ReportGoal{
		Title: g.title, Metric: g.metric, DistanceMetres: g.distance, CustomUnit: g.customUnit, Site: g.site,
		Start: start, Current: current, Target: target, TargetDate: dates.Ptr(g.targetDate), AchievedOn: dates.Ptr(g.achievedOn),
		Percent: percent(g, start, current, target),
	}
	if g.metric == "lift_1rm" {
		out.Exercise = g.exercise
	}
	return out
}

// percent is how much of the way a goal has come, rounded down so that only a
// goal that is there says 100.
func percent(g goal, start, current, target *float64) *int {
	full := 100
	if g.achievedOn != nil {
		return &full
	}
	if current == nil || target == nil {
		return nil
	}
	reached := *current >= *target
	if g.direction == "decrease" {
		reached = *current <= *target
	}
	if reached {
		return &full
	}
	var way float64
	switch {
	case g.metric == "sessions_per_week":
		// In tenths, so 2.3 of 3 is worked out in whole numbers.
		way = 100 * math.Round(*current*10) / (*target * 10)
	case start == nil || *start == *target:
		return nil
	default:
		way = 100 * (*current - *start) / (*target - *start)
	}
	p := int(min(99, max(0, math.Trunc(way))))
	return &p
}

// sessionsPerWeek averages the days trained over the four weeks to the end of
// the period, or since the goal began if that is sooner, but never over less
// than a week. A day counts once, however many rows it left.
func sessionsPerWeek(trained []time.Time, startsOn, to time.Time) float64 {
	from := to.AddDate(0, 0, -27)
	if startsOn.After(from) {
		from = startsOn
	}
	days := map[time.Time]bool{}
	for _, d := range trained {
		if !d.Before(from) && !d.After(to) {
			days[d] = true
		}
	}
	weeks := max(1, (to.Sub(from).Hours()/24+1)/7)
	return math.Round(float64(len(days))/weeks*10) / 10
}
