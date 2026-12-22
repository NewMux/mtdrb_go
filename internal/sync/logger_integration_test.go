//go:build integration

package sync_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
)

// A session on a busy floor with no signal: a set ticked by mistake and
// removed, the taken rack swapped for a machine, notes on the exercise and on
// a set. It lands in one batch and reaches every other device, removals
// included.
func TestAWorkoutCorrectedOfflineReachesEveryDevice(t *testing.T) {
	f := setup(t)
	var squat, press ids.ID
	if err := f.tx(t, func(tx pgx.Tx) error {
		if err := tx.QueryRow(context.Background(), `SELECT id FROM exercises WHERE name = 'Back Squat'`).Scan(&squat); err != nil {
			return err
		}
		return tx.QueryRow(context.Background(), `SELECT id FROM exercises WHERE name = 'Leg Press'`).Scan(&press)
	}); err != nil {
		t.Fatal(err)
	}
	clientID, programID, assignmentID := ids.New(), ids.New(), ids.New()
	blockID, dayID, rx := ids.New(), ids.New(), ids.New()
	workoutID, mistake, kept, slot := ids.New(), ids.New(), ids.New(), ids.New()
	at := func(s int) time.Time { return may1.Add(time.Duration(s) * time.Second) }
	start, _ := f.pullFrom(t, "")

	removal := op(t, sync.OpDeleteSet, at(5), map[string]any{
		"id": mistake, "workout_id": workoutID, "exercise_id": squat, "set_index": 1,
	})
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, at(0), map[string]any{"id": clientID, "full_name": "Dana"}),
		op(t, sync.OpSaveProgram, at(1), map[string]any{
			"id": programID, "name": "Strength",
			"blocks": []map[string]any{{"id": blockID, "name": "Block", "weeks": 4,
				"days": []map[string]any{{"id": dayID, "name": "Day A",
					"prescriptions": []map[string]any{{"id": rx, "exercise_id": squat, "target_sets": 3}}}}}},
		}),
		op(t, sync.OpAssignProgram, at(2), map[string]any{"id": assignmentID, "program_id": programID, "client_id": clientID}),
		op(t, sync.OpStartWorkout, at(3), map[string]any{
			"id": workoutID, "client_id": clientID, "assignment_id": assignmentID, "day_id": dayID,
		}),
		op(t, sync.OpLogSet, at(4), map[string]any{
			"id": mistake, "workout_id": workoutID, "exercise_id": squat, "program_exercise_id": rx, "set_index": 1, "reps": 5,
		}),
		removal,
		op(t, sync.OpSwapExercise, at(6), map[string]any{
			"id": slot, "workout_id": workoutID, "slot_id": rx, "exercise_id": press, "swapped_from_exercise_id": squat,
		}),
		op(t, sync.OpLogSet, at(7), map[string]any{
			"id": kept, "workout_id": workoutID, "exercise_id": press, "program_exercise_id": rx,
			"set_index": 1, "reps": 12, "load_grams": 120000, "notes": "Knees tracked well", "tempo": "3-1-1",
		}),
		op(t, sync.OpNoteExercise, at(8), map[string]any{
			"id": ids.New(), "workout_id": workoutID, "slot_id": rx, "exercise_id": press, "notes": "Seat on 4",
		}),
	))

	next, rows := f.pullFrom(t, start.Cursor)
	if gone := byID(rows["set_logs"], mistake); gone == nil || gone["deleted_at"] == nil {
		t.Errorf("the removal did not reach the other device: %v", gone)
	}
	set := byID(rows["set_logs"], kept)
	if set == nil || set["deleted_at"] != nil || set["notes"] != "Knees tracked well" ||
		set["tempo"] != "3-1-1" || set["program_exercise_id"] != rx.String() {
		t.Errorf("the set came back as %v", set)
	}
	slots := rows["workout_exercises"]
	if len(slots) != 1 || slots[0]["id"] != slot.String() || slots[0]["exercise_id"] != press.String() ||
		slots[0]["swapped_from_exercise_id"] != squat.String() || slots[0]["notes"] != "Seat on 4" {
		t.Fatalf("the slot came back as %v", slots)
	}
	if _, leaked := slots[0]["tenant_id"]; leaked {
		t.Error("the projection sends tenant_id")
	}

	// The removal resent, a removal of a set nobody has, and a clearing of the
	// note from a device that never heard of the swap.
	applied(t, f.push(t, removal,
		op(t, sync.OpDeleteSet, at(9), map[string]any{"id": ids.New(), "workout_id": workoutID}),
		op(t, sync.OpNoteExercise, at(10), map[string]any{
			"id": ids.New(), "workout_id": workoutID, "slot_id": rx, "exercise_id": squat, "notes": "",
		}),
	))
	_, rows = f.pullFrom(t, next.Cursor)
	if len(rows["set_logs"]) != 0 {
		t.Errorf("a resent removal touched %d sets", len(rows["set_logs"]))
	}
	if slots := rows["workout_exercises"]; len(slots) != 1 || slots[0]["notes"] != "" || slots[0]["exercise_id"] != press.String() {
		t.Errorf("clearing the note left %v, want the swap untouched", slots)
	}

	// A correction to a workout nobody has is refused, alone.
	r := f.push(t, op(t, sync.OpDeleteSet, at(11), map[string]any{"id": kept, "workout_id": ids.New()}))
	if r.Rejected != 1 {
		t.Errorf("a removal from an unknown workout was %+v", r.Results)
	}
}
