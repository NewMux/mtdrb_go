package shares

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// buildRecap reads a finished workout into what its page will show, and
// returns whose workout it was.
func buildRecap(ctx context.Context, tx pgx.Tx, workoutID ids.ID, in RecapInput) (Recap, ids.ID, error) {
	var (
		clientID    ids.ID
		status      string
		performedOn time.Time
	)
	if err := tx.QueryRow(ctx,
		`SELECT client_id, status::text, performed_on FROM workout_sessions WHERE id = $1 AND deleted_at IS NULL`,
		workoutID).Scan(&clientID, &status, &performedOn); err != nil {
		if db.IsNoRows(err) {
			return Recap{}, ids.Nil, errs.NotFound("workout")
		}
		return Recap{}, ids.Nil, errs.Internal(err, "load workout to share")
	}
	if status != "completed" {
		return Recap{}, ids.Nil, errs.Conflict(errs.CodeInvalidTransition,
			"finish the workout before sending its recap")
	}

	heading, err := loadHeading(ctx, tx, clientID, in.Message, in.Units)
	if err != nil {
		return Recap{}, ids.Nil, err
	}
	recap := Recap{
		Heading: heading, PerformedOn: dates.Of(performedOn), DurationMinutes: in.DurationMinutes,
		Exercises: []RecapExercise{},
	}

	// Exercises in the order they were first done, and their sets as the
	// logger numbers them. Ids are minted in time order on the device, so the
	// smallest id in a group is its first set.
	rows, err := tx.Query(ctx, `
		SELECT sl.exercise_id, e.name, sl.reps, sl.load_grams, sl.notes
		  FROM set_logs sl JOIN exercises e ON e.id = sl.exercise_id
		 WHERE sl.workout_session_id = $1 AND sl.deleted_at IS NULL
		   AND sl.completed AND NOT sl.is_warmup
		 ORDER BY first_value(sl.id) OVER (PARTITION BY sl.exercise_id ORDER BY sl.id), sl.set_index`, workoutID)
	if err != nil {
		return Recap{}, ids.Nil, errs.Internal(err, "load sets to share")
	}
	defer rows.Close()
	at := map[ids.ID]int{}
	for rows.Next() {
		var (
			exerciseID ids.ID
			name, note string
			set        RecapSet
		)
		if err := rows.Scan(&exerciseID, &name, &set.Reps, &set.LoadGrams, &note); err != nil {
			return Recap{}, ids.Nil, errs.Internal(err, "read a set to share")
		}
		if in.IncludeNotes {
			set.Note = note
		}
		i, seen := at[exerciseID]
		if !seen {
			i = len(recap.Exercises)
			at[exerciseID] = i
			recap.Exercises = append(recap.Exercises, RecapExercise{Name: name})
		}
		recap.Exercises[i].Sets = append(recap.Exercises[i].Sets, set)
		recap.Sets++
		if set.Reps != nil && set.LoadGrams != nil {
			recap.VolumeGrams += int64(*set.Reps) * int64(*set.LoadGrams)
		}
	}
	if err := rows.Err(); err != nil {
		return Recap{}, ids.Nil, errs.Internal(err, "read sets to share")
	}
	if recap.Sets == 0 {
		return Recap{}, ids.Nil, errs.Invalid(errs.CodeValidation, "no working sets were logged in this workout")
	}

	if in.IncludeNotes {
		if err := addExerciseNotes(ctx, tx, workoutID, at, recap.Exercises); err != nil {
			return Recap{}, ids.Nil, err
		}
	}

	lifts, err := loadLifts(ctx, tx, clientID, performedOn)
	if err != nil {
		return Recap{}, ids.Nil, err
	}
	var before, now []lift
	self := workoutID.String()
	for _, l := range lifts {
		switch {
		case l.workout == self:
			now = append(now, l)
		// Earlier in the day too: the lifts come in the order they were done.
		case l.on.Before(performedOn) || l.workout < self:
			before = append(before, l)
		}
	}
	recap.Records = records(before, now)
	return recap, clientID, nil
}

// addExerciseNotes puts the trainer's note on each exercise that was done.
func addExerciseNotes(ctx context.Context, tx pgx.Tx, workoutID ids.ID, at map[ids.ID]int, exercises []RecapExercise) error {
	rows, err := tx.Query(ctx, `
		SELECT exercise_id, notes FROM workout_exercises
		 WHERE workout_session_id = $1 AND notes <> '' ORDER BY id`, workoutID)
	if err != nil {
		return errs.Internal(err, "load exercise notes to share")
	}
	defer rows.Close()
	for rows.Next() {
		var exerciseID ids.ID
		var note string
		if err := rows.Scan(&exerciseID, &note); err != nil {
			return errs.Internal(err, "read an exercise note to share")
		}
		i, done := at[exerciseID]
		if !done {
			continue
		}
		if exercises[i].Note != "" {
			note = exercises[i].Note + "\n" + note
		}
		exercises[i].Note = note
	}
	return errs.Wrap(rows.Err(), "read exercise notes to share")
}

// loadLifts reads every set that can hold a record, up to and including a day,
// in the order they were done.
func loadLifts(ctx context.Context, tx pgx.Tx, clientID ids.ID, until time.Time) ([]lift, error) {
	rows, err := tx.Query(ctx, `
		SELECT sl.exercise_id::text, e.name, ws.id::text, ws.performed_on, sl.reps, sl.load_grams
		  FROM set_logs sl
		  JOIN workout_sessions ws ON ws.id = sl.workout_session_id
		  JOIN exercises e ON e.id = sl.exercise_id
		 WHERE ws.client_id = $1 AND ws.deleted_at IS NULL AND sl.deleted_at IS NULL
		   AND ws.performed_on <= $2
		   AND sl.completed AND NOT sl.is_warmup
		   AND sl.reps BETWEEN 1 AND $3 AND sl.load_grams > 0
		 ORDER BY ws.performed_on, ws.id, sl.id`, clientID, until, maxRecordReps)
	if err != nil {
		return nil, errs.Internal(err, "load lifts")
	}
	defer rows.Close()
	var out []lift
	for rows.Next() {
		var l lift
		if err := rows.Scan(&l.exercise, &l.name, &l.workout, &l.on, &l.reps, &l.loadGrams); err != nil {
			return nil, errs.Internal(err, "read a lift")
		}
		out = append(out, l)
	}
	return out, errs.Wrap(rows.Err(), "read lifts")
}
