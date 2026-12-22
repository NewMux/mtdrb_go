package programming

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// WorkoutExercise is what happened to one place in a workout, apart from the
// sets logged in it: whether another exercise took the prescribed one's
// place, and the note about it.
//
// The programme keeps what was prescribed. A swap is a fact about one
// workout, so the next one opens on the prescription again (and the app
// offers the same swap, rather than assuming it).
type WorkoutExercise struct {
	ID        ids.ID `json:"id"`
	WorkoutID ids.ID `json:"workout_id"`
	// SlotID is the prescription's id, or the exercise's own id when it was
	// added on the floor.
	SlotID       ids.ID `json:"slot_id"`
	ExerciseID   ids.ID `json:"exercise_id"`
	ExerciseName string `json:"exercise_name"`
	// SwappedFromExerciseID is the prescribed exercise while the slot is
	// swapped.
	SwappedFromExerciseID *ids.ID `json:"swapped_from_exercise_id,omitempty"`
	Notes                 string  `json:"notes"`
	ServerSeq             int64   `json:"server_seq"`
}

// maxExerciseNote bounds the note on one exercise of a workout, in
// characters, as the column's check does.
const maxExerciseNote = 2000

// SwapExerciseInput puts another exercise in a prescription's place.
type SwapExerciseInput struct {
	// ID is the id the device minted for the slot's row, when there is one.
	ID        *ids.ID
	WorkoutID ids.ID
	SlotID    ids.ID
	// ExerciseID is what is performed instead. The prescribed exercise itself
	// swaps the slot back.
	ExerciseID ids.ID
	// SwappedFromID is the exercise the device showed as prescribed. Nil reads
	// it from the programme.
	SwappedFromID *ids.ID
}

// SwapExercise replaces the exercise performed in a slot for one workout.
//
// Sets already logged stay on the exercise they were performed with: two
// squats before the rack was needed are two squats. The slot's note is left
// alone, so a swap from one device cannot undo a note typed on another.
func (s *Service) SwapExercise(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in SwapExerciseInput) (WorkoutExercise, error) {
	if err := checkSlot(ctx, tx, in.WorkoutID, in.SlotID, in.ExerciseID); err != nil {
		return WorkoutExercise{}, err
	}
	from := in.SwappedFromID
	if from == nil || *from == ids.Nil {
		var prescribed ids.ID
		err := tx.QueryRow(ctx,
			`SELECT exercise_id FROM program_exercises WHERE id = $1`, in.SlotID).Scan(&prescribed)
		if db.IsNoRows(err) {
			return WorkoutExercise{}, errs.Invalid(errs.CodeValidation, "a swap needs the exercise it replaces").
				WithField("swapped_from_exercise_id", "is required when the slot is not a prescription")
		}
		if err != nil {
			return WorkoutExercise{}, errs.Internal(err, "read the prescribed exercise")
		}
		from = &prescribed
	} else if err := exerciseVisible(ctx, tx, *from); err != nil {
		return WorkoutExercise{}, err
	}
	if *from == in.ExerciseID {
		from = nil
	}

	return saveSlot(ctx, tx, `
		INSERT INTO workout_exercises
			(id, tenant_id, workout_session_id, slot_id, exercise_id, swapped_from_exercise_id)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (workout_session_id, slot_id) DO UPDATE SET
			exercise_id = EXCLUDED.exercise_id,
			swapped_from_exercise_id = EXCLUDED.swapped_from_exercise_id
		RETURNING id`,
		db.ResolveID(in.ID), tenantID, in.WorkoutID, in.SlotID, in.ExerciseID, from)
}

// NoteExerciseInput writes the note on one exercise of a workout.
type NoteExerciseInput struct {
	ID        *ids.ID
	WorkoutID ids.ID
	SlotID    ids.ID
	// ExerciseID is what the slot holds, used only when nothing has been
	// recorded about the slot yet.
	ExerciseID ids.ID
	Notes      string
}

// NoteExercise saves the note on a slot, last write wins; an empty note
// clears it. It never changes which exercise is in the slot.
func (s *Service) NoteExercise(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in NoteExerciseInput) (WorkoutExercise, error) {
	notes := strings.TrimSpace(in.Notes)
	if utf8.RuneCountInString(notes) > maxExerciseNote {
		return WorkoutExercise{}, errs.Invalid(errs.CodeValidation,
			"an exercise note is limited to %d characters", maxExerciseNote).
			WithField("notes", "is too long")
	}
	if err := checkSlot(ctx, tx, in.WorkoutID, in.SlotID, in.ExerciseID); err != nil {
		return WorkoutExercise{}, err
	}
	return saveSlot(ctx, tx, `
		INSERT INTO workout_exercises (id, tenant_id, workout_session_id, slot_id, exercise_id, notes)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (workout_session_id, slot_id) DO UPDATE SET notes = EXCLUDED.notes
		RETURNING id`,
		db.ResolveID(in.ID), tenantID, in.WorkoutID, in.SlotID, in.ExerciseID, notes)
}

// checkSlot confirms the workout and the exercise are the caller's to use.
// Foreign keys look past row-level security, so they alone would accept
// another practice's exercise.
func checkSlot(ctx context.Context, tx pgx.Tx, workoutID, slotID, exerciseID ids.ID) error {
	if slotID == ids.Nil {
		return errs.Invalid(errs.CodeValidation, "which exercise of the workout is not named").
			WithField("slot_id", "is required")
	}
	if err := workoutVisible(ctx, tx, workoutID); err != nil {
		return err
	}
	return exerciseVisible(ctx, tx, exerciseID)
}

func workoutVisible(ctx context.Context, tx pgx.Tx, workoutID ids.ID) error {
	var visible bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM workout_sessions WHERE id = $1 AND deleted_at IS NULL)`,
		workoutID).Scan(&visible); err != nil {
		return errs.Internal(err, "check workout")
	}
	if !visible {
		return errs.NotFound("workout")
	}
	return nil
}

func exerciseVisible(ctx context.Context, tx pgx.Tx, exerciseID ids.ID) error {
	var visible bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM exercises WHERE id = $1)`, exerciseID).Scan(&visible); err != nil {
		return errs.Internal(err, "check exercise")
	}
	if !visible {
		return errs.NotFound("exercise")
	}
	return nil
}

// saveSlot runs one slot upsert and reads the row back whole.
func saveSlot(ctx context.Context, tx pgx.Tx, sql string, args ...any) (WorkoutExercise, error) {
	var id ids.ID
	if err := tx.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
		if db.IsUniqueViolation(err, "workout_exercises_pkey") {
			return WorkoutExercise{}, db.ErrIDTakenElsewhere("workout exercise")
		}
		return WorkoutExercise{}, errs.Internal(err, "save workout exercise")
	}
	list, err := slotsWhere(ctx, tx, "we.id = $1", id)
	if err != nil {
		return WorkoutExercise{}, err
	}
	if len(list) == 0 {
		return WorkoutExercise{}, errs.NotFound("workout exercise")
	}
	return list[0], nil
}

// slotsWhere lists workout exercises matching a condition written here, not
// by a caller.
func slotsWhere(ctx context.Context, tx pgx.Tx, where string, args ...any) ([]WorkoutExercise, error) {
	rows, err := tx.Query(ctx, `
		SELECT we.id, we.workout_session_id, we.slot_id, we.exercise_id, e.name,
		       we.swapped_from_exercise_id, we.notes, we.server_seq
		  FROM workout_exercises we
		  JOIN exercises e ON e.id = we.exercise_id
		 WHERE `+where+`
		 ORDER BY we.created_at, we.id`, args...)
	if err != nil {
		return nil, errs.Internal(err, "load workout exercises")
	}
	defer rows.Close()

	out := []WorkoutExercise{}
	for rows.Next() {
		var x WorkoutExercise
		if err := rows.Scan(&x.ID, &x.WorkoutID, &x.SlotID, &x.ExerciseID, &x.ExerciseName,
			&x.SwappedFromExerciseID, &x.Notes, &x.ServerSeq); err != nil {
			return nil, errs.Internal(err, "scan workout exercise")
		}
		out = append(out, x)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read workout exercises")
	}
	return out, nil
}

// DeleteSetInput names a set to remove.
type DeleteSetInput struct {
	WorkoutID ids.ID
	SetID     ids.ID
	// ExerciseID and SetIndex are the set's natural key, for a device whose id
	// for it lost to another device's: both logged set 2 offline, the server
	// kept one row, and this device has not pulled it yet. Zero values match
	// by id alone.
	ExerciseID ids.ID
	SetIndex   int
}

// DeleteSet removes a set logged by mistake and reports whether there was
// one to remove.
//
// A set that is already gone, or never arrived, is a success: the trainer
// wants it not to be there, and it is not. The row is kept, marked deleted,
// so that every other device hears of it.
func (s *Service) DeleteSet(ctx context.Context, tx pgx.Tx, in DeleteSetInput) (bool, error) {
	if err := workoutVisible(ctx, tx, in.WorkoutID); err != nil {
		return false, err
	}
	tag, err := tx.Exec(ctx, `
		UPDATE set_logs SET deleted_at = $3
		 WHERE id = $1 AND workout_session_id = $2 AND deleted_at IS NULL`,
		in.SetID, in.WorkoutID, s.clock.Now())
	if err != nil {
		return false, errs.Internal(err, "delete set")
	}
	if tag.RowsAffected() > 0 {
		return true, nil
	}
	if in.ExerciseID == ids.Nil || in.SetIndex <= 0 {
		return false, nil
	}
	// The natural key stands in only for an id the server has never seen. One
	// it has already removed must not take the set logged in its place.
	tag, err = tx.Exec(ctx, `
		UPDATE set_logs SET deleted_at = $5
		 WHERE workout_session_id = $2 AND exercise_id = $3 AND set_index = $4
		   AND deleted_at IS NULL
		   AND NOT EXISTS (SELECT 1 FROM set_logs known WHERE known.id = $1)`,
		in.SetID, in.WorkoutID, in.ExerciseID, in.SetIndex, s.clock.Now())
	if err != nil {
		return false, errs.Internal(err, "delete set")
	}
	return tag.RowsAffected() > 0, nil
}

// removedSet returns a set by id if it has been deleted, so that a late
// correction to it does not bring it back.
func (s *Service) removedSet(ctx context.Context, tx pgx.Tx, setID ids.ID) (*SetLog, error) {
	var l SetLog
	err := tx.QueryRow(ctx, `
		SELECT id, exercise_id, program_exercise_id, set_index, reps, load_grams, rpe_tenths,
		       rir, rest_seconds, tempo, is_warmup, completed, notes, form_check_media_id, server_seq
		  FROM set_logs WHERE id = $1 AND deleted_at IS NOT NULL`, setID,
	).Scan(&l.ID, &l.ExerciseID, &l.ProgramExerciseID, &l.SetIndex, &l.Reps, &l.LoadGrams,
		&l.RPETenths, &l.RIR, &l.RestSeconds, &l.Tempo, &l.IsWarmup, &l.Completed, &l.Notes,
		&l.FormCheckMediaID, &l.ServerSeq)
	if db.IsNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, errs.Internal(err, "read removed set")
	}
	return &l, nil
}

// prescriptionFor returns the prescription a set answers if it belongs to the
// programme this workout follows, else nil.
//
// Dropped rather than refused: the trainer may have rebuilt the programme on
// another device while this one was offline, and what the client lifted is
// worth keeping without the link. Kept unchecked, the link would let a set
// claim to answer another client's plan, or another practice's.
func (s *Service) prescriptionFor(ctx context.Context, tx pgx.Tx, workoutID ids.ID, prescriptionID *ids.ID) (*ids.ID, error) {
	if prescriptionID == nil || *prescriptionID == ids.Nil {
		return nil, nil
	}
	var known bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			  FROM workout_sessions ws
			  JOIN program_days wd ON wd.id = ws.day_id
			  JOIN program_blocks wb ON wb.id = wd.block_id
			  JOIN program_blocks b ON b.program_id = wb.program_id
			  JOIN program_days d ON d.block_id = b.id
			  JOIN program_exercises pe ON pe.day_id = d.id
			 WHERE ws.id = $1 AND pe.id = $2)`, workoutID, *prescriptionID).Scan(&known); err != nil {
		return nil, errs.Internal(err, "check prescription")
	}
	if !known {
		return nil, nil
	}
	return prescriptionID, nil
}
