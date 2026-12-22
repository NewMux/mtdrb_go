//go:build integration

package programming_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/programming"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// plannedWorkout opens a workout on a programme day that prescribes one
// exercise, and returns the workout and the prescription.
func (f fixture) plannedWorkout(t *testing.T, clientID, exerciseID ids.ID) (workoutID, prescriptionID ids.ID) {
	t.Helper()
	ctx := context.Background()
	programID, blockID, dayID := ids.New(), ids.New(), ids.New()
	prescriptionID = ids.New()
	if err := f.tx(t, func(tx pgx.Tx) error {
		if _, err := f.svc.SaveProgram(ctx, tx, f.tenantID, programming.SaveProgramInput{
			ID: programID, Name: "Strength",
			Blocks: []programming.SaveBlockInput{{ID: blockID, Name: "Block", Weeks: 4,
				Days: []programming.SaveDayInput{{ID: dayID, Name: "Day A",
					Prescriptions: []programming.SavePrescriptionInput{{ID: prescriptionID, ExerciseID: exerciseID, TargetSets: 3}},
				}},
			}},
		}); err != nil {
			return err
		}
		w, err := f.svc.StartWorkout(ctx, tx, f.tenantID, programming.StartWorkoutInput{
			ClientID: clientID, DayID: &dayID, PerformedOn: apr1,
		})
		workoutID = w.ID
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return workoutID, prescriptionID
}

// A swap is a fact about one workout: the sets done before it stay where they
// were performed, the note survives it, and the programme still prescribes
// what it prescribed. Naming the prescribed exercise undoes it.
func TestSwappingAnExerciseKeepsTheSlotAndTheProgramme(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat, press := f.exerciseNamed(t, "Back Squat"), f.exerciseNamed(t, "Leg Press")
	workoutID, rx := f.plannedWorkout(t, f.newClient(t, "Dana"), squat)

	if err := f.tx(t, func(tx pgx.Tx) error {
		if _, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
			WorkoutID: workoutID, ExerciseID: squat, ProgramExerciseID: &rx, SetIndex: 1, Reps: ptr(5),
		}); err != nil {
			return err
		}
		if _, err := f.svc.NoteExercise(ctx, tx, f.tenantID, programming.NoteExerciseInput{
			WorkoutID: workoutID, SlotID: rx, ExerciseID: squat, Notes: "  Rack taken after one set ",
		}); err != nil {
			return err
		}
		// Without naming what it replaces: the programme says.
		swapped, err := f.svc.SwapExercise(ctx, tx, f.tenantID, programming.SwapExerciseInput{
			WorkoutID: workoutID, SlotID: rx, ExerciseID: press,
		})
		if err != nil {
			return err
		}
		if swapped.ExerciseID != press || swapped.SwappedFromExerciseID == nil || *swapped.SwappedFromExerciseID != squat {
			t.Errorf("the swap was stored as %+v", swapped)
		}
		if swapped.Notes != "Rack taken after one set" || swapped.ExerciseName != "Leg Press" {
			t.Errorf("the slot reads %q, %q after the swap", swapped.ExerciseName, swapped.Notes)
		}
		if _, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
			WorkoutID: workoutID, ExerciseID: press, ProgramExerciseID: &rx, SetIndex: 1, Reps: ptr(10),
		}); err != nil {
			return err
		}

		w, err := f.svc.GetWorkout(ctx, tx, workoutID)
		if err != nil {
			return err
		}
		if len(w.Exercises) != 1 || len(w.Sets) != 2 {
			t.Fatalf("the workout has %d slots and %d sets, want 1 and 2", len(w.Exercises), len(w.Sets))
		}
		for _, set := range w.Sets {
			if set.ProgramExerciseID == nil || *set.ProgramExerciseID != rx {
				t.Errorf("the %s set lost its prescription", set.ExerciseName)
			}
		}
		var prescribed ids.ID
		if err := tx.QueryRow(ctx, `SELECT exercise_id FROM program_exercises WHERE id = $1`, rx).Scan(&prescribed); err != nil {
			return err
		}
		if prescribed != squat {
			t.Error("the swap rewrote the programme")
		}

		back, err := f.svc.SwapExercise(ctx, tx, f.tenantID, programming.SwapExerciseInput{
			WorkoutID: workoutID, SlotID: rx, ExerciseID: squat, SwappedFromID: &squat,
		})
		if err != nil {
			return err
		}
		if back.SwappedFromExerciseID != nil || back.ExerciseID != squat || back.ID != swapped.ID {
			t.Errorf("swapping back left %+v", back)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Removing a set takes it out of the history and the records it fed, and
// frees its place: the same set done again is a new one, which a late
// correction to the removed one leaves alone.
func TestARemovedSetLeavesTheHistoryAndStaysRemoved(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID, squat := f.newClient(t, "Dana"), f.exerciseNamed(t, "Back Squat")
	workoutID, _ := f.plannedWorkout(t, clientID, squat)
	wrong, right := ids.New(), ids.New()

	if err := f.tx(t, func(tx pgx.Tx) error {
		log := func(id ids.ID, load int) programming.SetLog {
			t.Helper()
			set, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
				ID: &id, WorkoutID: workoutID, ExerciseID: squat, SetIndex: 1, Reps: ptr(5), LoadGrams: &load,
			})
			if err != nil {
				t.Fatal(err)
			}
			return set
		}
		remove := func(id ids.ID) bool {
			t.Helper()
			removed, err := f.svc.DeleteSet(ctx, tx, programming.DeleteSetInput{
				WorkoutID: workoutID, SetID: id, ExerciseID: squat, SetIndex: 1,
			})
			if err != nil {
				t.Fatal(err)
			}
			return removed
		}

		log(wrong, 1_000_000)
		if !remove(wrong) {
			t.Error("the set was not there to remove")
		}
		previous, err := f.svc.PreviousPerformanceFor(ctx, tx, clientID, squat, nil)
		if err != nil {
			return err
		}
		points, err := f.svc.ExerciseProgression(ctx, tx, clientID, squat, 0)
		if err != nil {
			return err
		}
		if len(previous.Sets) != 0 || len(points) != 0 {
			t.Errorf("the removed set still counts: %d previous sets, %d progression points", len(previous.Sets), len(points))
		}

		log(right, 100_000)
		// A second delete of the first set, and a correction to it, both late.
		if remove(wrong) {
			t.Error("deleting the removed set again took its replacement")
		}
		log(wrong, 1_050_000)

		w, err := f.svc.GetWorkout(ctx, tx, workoutID)
		if err != nil {
			return err
		}
		if len(w.Sets) != 1 || w.Sets[0].ID != right || *w.Sets[0].LoadGrams != 100_000 {
			t.Errorf("the workout holds %+v, want only the set done again", w.Sets)
		}

		// An id this server never saw, because another device's row won the
		// place: the place names it.
		if !remove(ids.New()) {
			t.Error("a set known only by its place was not removed")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// What was lifted is kept whatever became of the plan: a prescription that is
// not in this workout's programme is dropped from the set, not refused.
func TestASetKeepsOnlyAPrescriptionFromItsOwnProgramme(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat := f.exerciseNamed(t, "Back Squat")
	workoutID, mine := f.plannedWorkout(t, f.newClient(t, "Dana"), squat)
	_, theirs := f.plannedWorkout(t, f.newClient(t, "Leo"), squat)
	gone := ids.New()

	if err := f.tx(t, func(tx pgx.Tx) error {
		for i, c := range []struct {
			rx   ids.ID
			kept bool
		}{{mine, true}, {theirs, false}, {gone, false}} {
			set, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
				WorkoutID: workoutID, ExerciseID: squat, ProgramExerciseID: &c.rx, SetIndex: i + 1, Reps: ptr(5),
			})
			if err != nil {
				return err
			}
			if (set.ProgramExerciseID != nil) != c.kept {
				t.Errorf("set %d has prescription %v, want kept = %v", i+1, set.ProgramExerciseID, c.kept)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Repeating last time fills in what is left and never replaces what was done
// today, however often it is asked for.
func TestCloningLastTimeLeavesTodaysSetsAlone(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat := f.exerciseNamed(t, "Back Squat")
	client := f.newClient(t, "Dana")
	before, _ := f.plannedWorkout(t, client, squat)
	today, _ := f.plannedWorkout(t, client, squat)

	if err := f.tx(t, func(tx pgx.Tx) error {
		log := func(workout ids.ID, index, reps int, warmup bool) error {
			_, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
				WorkoutID: workout, ExerciseID: squat, SetIndex: index, Reps: ptr(reps), IsWarmup: warmup})
			return err
		}
		for i := 1; i <= 3; i++ {
			if err := log(before, i, 5, false); err != nil {
				return err
			}
		}
		if err := log(today, 1, 10, true); err != nil {
			return err
		}
		if err := log(today, 2, 7, false); err != nil {
			return err
		}
		for round, added := range []int{2, 0} {
			got, err := f.svc.ClonePreviousSets(ctx, tx, f.tenantID, today, squat)
			if err != nil {
				return err
			}
			if got.Sets == nil || len(got.Sets) != added {
				t.Errorf("round %d added %v, want %d sets", round, got.Sets, added)
			}
		}
		w, err := f.svc.GetWorkout(ctx, tx, today)
		if err != nil {
			return err
		}
		if len(w.Sets) != 4 {
			t.Fatalf("the workout holds %d sets, want 4", len(w.Sets))
		}
		if !w.Sets[0].IsWarmup || *w.Sets[1].Reps != 7 || !w.Sets[1].Completed {
			t.Errorf("what was done today changed: %+v", w.Sets[:2])
		}
		for _, set := range w.Sets[2:] {
			if set.Completed || *set.Reps != 5 {
				t.Errorf("a set from last time came in as %+v", set)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestASwapOrNoteIsRefusedWhenItCannotBeKept(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat, press := f.exerciseNamed(t, "Back Squat"), f.exerciseNamed(t, "Leg Press")
	workoutID, rx := f.plannedWorkout(t, f.newClient(t, "Dana"), squat)

	// Another practice's exercise: the foreign key alone would accept it.
	other, foreign := ids.New(), ids.New()
	owner := testsupport.OpenOwner(t)
	if _, err := owner.Raw().Exec(ctx,
		`INSERT INTO tenants (id, name, default_currency) VALUES ($1, 'Other Gym', 'EUR')`, other); err != nil {
		t.Fatal(err)
	}
	if err := f.pool.InTenantTx(ctx, other, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO exercises (id, tenant_id, name, category) VALUES ($1, $2, 'Theirs', 'squat')`, foreign, other)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	swap := func(in programming.SwapExerciseInput) func(pgx.Tx) error {
		return func(tx pgx.Tx) error { _, err := f.svc.SwapExercise(ctx, tx, f.tenantID, in); return err }
	}
	note := func(in programming.NoteExerciseInput) func(pgx.Tx) error {
		return func(tx pgx.Tx) error { _, err := f.svc.NoteExercise(ctx, tx, f.tenantID, in); return err }
	}
	set := func(in programming.LogSetInput) func(pgx.Tx) error {
		in.SetIndex = 1
		return func(tx pgx.Tx) error { _, err := f.svc.LogSet(ctx, tx, f.tenantID, in); return err }
	}
	// Another practice's workout, which the foreign key alone would accept.
	theirWorkout := ids.New()
	if err := f.pool.InTenantTx(ctx, other, func(tx pgx.Tx) error {
		theirClient := ids.New()
		if _, err := tx.Exec(ctx,
			`INSERT INTO clients (id, tenant_id, full_name) VALUES ($1, $2, 'Theirs')`, theirClient, other); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO workout_sessions (id, tenant_id, client_id, performed_on) VALUES ($1, $2, $3, '2026-04-01')`,
			theirWorkout, other, theirClient)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		run  func(pgx.Tx) error
		kind errs.Kind
	}{
		"another practice's exercise":          {swap(programming.SwapExerciseInput{WorkoutID: workoutID, SlotID: rx, ExerciseID: foreign}), errs.KindNotFound},
		"replacing theirs":                     {swap(programming.SwapExerciseInput{WorkoutID: workoutID, SlotID: rx, ExerciseID: press, SwappedFromID: &foreign}), errs.KindNotFound},
		"a set in another practice's workout":  {set(programming.LogSetInput{WorkoutID: theirWorkout, ExerciseID: squat}), errs.KindNotFound},
		"a set of another practice's exercise": {set(programming.LogSetInput{WorkoutID: workoutID, ExerciseID: foreign}), errs.KindNotFound},
		"a set note too long":                  {set(programming.LogSetInput{WorkoutID: workoutID, ExerciseID: squat, Notes: strings.Repeat("ي", 2001)}), errs.KindInvalid},
		"no such workout":                      {swap(programming.SwapExerciseInput{WorkoutID: ids.New(), SlotID: rx, ExerciseID: press}), errs.KindNotFound},
		"nothing to replace":                   {swap(programming.SwapExerciseInput{WorkoutID: workoutID, SlotID: ids.New(), ExerciseID: press}), errs.KindInvalid},
		"no slot":                              {note(programming.NoteExerciseInput{WorkoutID: workoutID, ExerciseID: squat, Notes: "x"}), errs.KindInvalid},
		"a note too long":                      {note(programming.NoteExerciseInput{WorkoutID: workoutID, SlotID: rx, ExerciseID: squat, Notes: strings.Repeat("ي", 2001)}), errs.KindInvalid},
	} {
		if err := f.tx(t, c.run); err == nil || errs.KindOf(err) != c.kind {
			t.Errorf("%s: got %v, want kind %v", name, err, c.kind)
		}
	}
	if err := f.tx(t, note(programming.NoteExerciseInput{
		WorkoutID: workoutID, SlotID: rx, ExerciseID: squat, Notes: strings.Repeat("ي", 2000)})); err != nil {
		t.Errorf("a note at the limit was refused: %v", err)
	}
}

// Row-level security holds the corrections to the caller's own workouts: a
// portal client to theirs, a practice to its own.
func TestCorrectionsAreIsolated(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat, press := f.exerciseNamed(t, "Back Squat"), f.exerciseNamed(t, "Leg Press")
	alice := f.newClient(t, "Alice")
	aliceWorkout, _ := f.plannedWorkout(t, alice, squat)
	bobWorkout, bobRx := f.plannedWorkout(t, f.newClient(t, "Bob"), squat)
	aliceSet, bobSet := ids.New(), ids.New()
	if err := f.tx(t, func(tx pgx.Tx) error {
		for w, id := range map[ids.ID]ids.ID{aliceWorkout: aliceSet, bobWorkout: bobSet} {
			if _, err := f.svc.LogSet(ctx, tx, f.tenantID, programming.LogSetInput{
				ID: &id, WorkoutID: w, ExerciseID: squat, SetIndex: 1, Reps: ptr(5),
			}); err != nil {
				return err
			}
		}
		_, err := f.svc.NoteExercise(ctx, tx, f.tenantID, programming.NoteExerciseInput{
			WorkoutID: bobWorkout, SlotID: bobRx, ExerciseID: squat, Notes: "Bob's",
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	other := ids.New()
	owner := testsupport.OpenOwner(t)
	if _, err := owner.Raw().Exec(ctx,
		`INSERT INTO tenants (id, name, default_currency) VALUES ($1, 'Other Gym', 'EUR')`, other); err != nil {
		t.Fatal(err)
	}
	for who, in := range map[string]func(func(pgx.Tx) error) error{
		"another client":   func(fn func(pgx.Tx) error) error { return f.pool.InPortalTx(ctx, f.tenantID, alice, fn) },
		"another practice": func(fn func(pgx.Tx) error) error { return f.pool.InTenantTx(ctx, other, fn) },
	} {
		if err := in(func(tx pgx.Tx) error {
			_, err := f.svc.DeleteSet(ctx, tx, programming.DeleteSetInput{WorkoutID: bobWorkout, SetID: bobSet})
			return err
		}); errs.KindOf(err) != errs.KindNotFound {
			t.Errorf("%s deleting Bob's set got %v, want not found", who, err)
		}
		if err := in(func(tx pgx.Tx) error {
			_, err := f.svc.SwapExercise(ctx, tx, f.tenantID, programming.SwapExerciseInput{
				WorkoutID: bobWorkout, SlotID: bobRx, ExerciseID: press,
			})
			return err
		}); errs.KindOf(err) != errs.KindNotFound {
			t.Errorf("%s swapping Bob's exercise got %v, want not found", who, err)
		}
		if err := in(func(tx pgx.Tx) error {
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM workout_exercises`).Scan(&n); err != nil {
				return err
			}
			if n != 0 {
				t.Errorf("%s reads %d of Bob's exercise notes", who, n)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Their own is theirs to correct.
	if err := f.pool.InPortalTx(ctx, f.tenantID, alice, func(tx pgx.Tx) error {
		removed, err := f.svc.DeleteSet(ctx, tx, programming.DeleteSetInput{WorkoutID: aliceWorkout, SetID: aliceSet})
		if err == nil && !removed {
			t.Error("Alice's own set was not removed")
		}
		return err
	}); err != nil {
		t.Errorf("a portal client could not remove their own set: %v", err)
	}
}
