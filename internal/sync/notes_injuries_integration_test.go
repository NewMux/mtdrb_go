//go:build integration

package sync_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/programming"
	"github.com/NewMux/mtdrb_go/internal/sync"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// ---------------------------------------------------------------------------
// Coach notes and the injury log, offline
// ---------------------------------------------------------------------------

func injuryDoc(id, clientID ids.ID, extra map[string]any) map[string]any {
	doc := map[string]any{
		"id": id, "client_id": clientID, "body_area": "knee", "side": "left",
		"title": "Patellar tendon pain", "description": "Sore on deep flexion",
		"severity": 2, "avoid_categories": []string{"lunge", "squat"}, "onset_on": "2026-04-20",
	}
	for k, v := range extra {
		doc[k] = v
	}
	return doc
}

// Notes written with no signal reach the server in one batch under the
// device's ids, dated when the trainer wrote them rather than when the phone
// found signal; an edit and a removal reach every other device.
func TestNotesWrittenOfflineReachEveryDevice(t *testing.T) {
	f := setup(t)
	clientID, first, second := ids.New(), ids.New(), ids.New()
	workoutID := ids.New()
	evening := may1.Add(-5 * time.Hour)

	start, _ := f.pullFrom(t, "")
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Morgan"}),
		op(t, sync.OpStartWorkout, may1.Add(time.Second), map[string]any{"id": workoutID, "client_id": clientID}),
		// Written the evening before the phone found signal (the fixture's
		// clock is may1); a moment ahead of the server's clock would be now.
		op(t, sync.OpSaveNote, may1.Add(time.Minute), map[string]any{
			"id": first, "client_id": clientID, "kind": "check_in", "body": "Slept badly, keep it light",
		}),
		op(t, sync.OpSaveNote, may1.Add(2*time.Minute), map[string]any{
			"id": second, "client_id": clientID, "kind": "session", "body": "Squat depth much better",
			"workout_id": workoutID, "pinned": true, "noted_at": evening,
		}),
	))

	next, rows := f.pullFrom(t, start.Cursor)
	notes := rows["client_notes"]
	if len(notes) != 2 {
		t.Fatalf("pulled %d notes, want 2", len(notes))
	}
	a, b := byID(notes, first), byID(notes, second)
	if a == nil || a["kind"] != "check_in" || a["body"] != "Slept badly, keep it light" || a["pinned"] != false {
		t.Errorf("the check-in came back as %v", a)
	}
	// No noted_at, and queued a minute ahead of the server's clock: now,
	// never above notes written after it.
	if got, _ := time.Parse(time.RFC3339, a["noted_at"].(string)); !got.Equal(may1) {
		t.Errorf("the check-in is dated %v, want the server's now (%v)", a["noted_at"], may1)
	}
	if b == nil || b["workout_id"] != workoutID.String() || b["pinned"] != true {
		t.Errorf("the session note came back as %v", b)
	}
	if got, _ := time.Parse(time.RFC3339, b["noted_at"].(string)); !got.Equal(evening) {
		t.Errorf("the session note is dated %v, want the moment the device sent", b["noted_at"])
	}
	if _, leaked := a["tenant_id"]; leaked {
		t.Error("the projection sends tenant_id")
	}

	// An edit is the whole note again, last write wins. Made the next day and
	// sent without a date, it keeps the one it has.
	f.clock.Advance(24 * time.Hour)
	applied(t, f.push(t, op(t, sync.OpSaveNote, may1.Add(3*time.Hour), map[string]any{
		"id": first, "client_id": clientID, "kind": "check_in", "body": "Slept badly — kept it light", "pinned": true,
	})))
	next2, rows := f.pullFrom(t, next.Cursor)
	if len(rows["client_notes"]) != 1 || rows["client_notes"][0]["body"] != "Slept badly — kept it light" ||
		rows["client_notes"][0]["pinned"] != true {
		t.Fatalf("the edit did not arrive: %v", rows["client_notes"])
	}
	if got, _ := time.Parse(time.RFC3339, rows["client_notes"][0]["noted_at"].(string)); !got.Equal(may1) {
		t.Errorf("the edit moved the note to %v, want it to stay at %v", rows["client_notes"][0]["noted_at"], may1)
	}

	// Removed, then edited from a device that had not heard: it stays removed.
	applied(t, f.push(t,
		op(t, sync.OpDeleteNote, may1.Add(4*time.Hour), map[string]any{"note_id": first}),
		op(t, sync.OpDeleteNote, may1.Add(5*time.Hour), map[string]any{"note_id": first}),
		op(t, sync.OpSaveNote, may1.Add(6*time.Hour), map[string]any{
			"id": first, "client_id": clientID, "body": "Back from the dead?",
		}),
	))
	_, rows = f.pullFrom(t, next2.Cursor)
	if len(rows["client_notes"]) != 1 || rows["client_notes"][0]["deleted_at"] == nil ||
		rows["client_notes"][0]["body"] != "Slept badly — kept it light" {
		t.Errorf("the removal did not hold: %v", rows["client_notes"])
	}

	var listed []crm.Note
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		listed, err = f.deps.CRM.NotesFor(context.Background(), tx, clientID, 0)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].ID != second {
		t.Errorf("listed %d notes after the removal, want only the session note", len(listed))
	}
}

// A note needs text and can only hang off the client's own workout.
func TestANoteIsRefusedWhenItCannotBeKept(t *testing.T) {
	f := setup(t)
	clientID, otherClient, otherWorkout := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Ada"}),
		op(t, sync.OpCreateClient, may1, map[string]any{"id": otherClient, "full_name": "Bo"}),
		op(t, sync.OpStartWorkout, may1.Add(time.Second), map[string]any{"id": otherWorkout, "client_id": otherClient}),
	))
	r := f.push(t,
		op(t, sync.OpSaveNote, may1.Add(time.Minute), map[string]any{"id": ids.New(), "client_id": clientID, "body": "   "}),
		op(t, sync.OpSaveNote, may1.Add(time.Minute), map[string]any{
			"id": ids.New(), "client_id": clientID, "body": "Good work", "workout_id": otherWorkout,
		}),
		op(t, sync.OpSaveNote, may1.Add(time.Minute), map[string]any{
			"id": ids.New(), "client_id": clientID, "body": "Hi", "kind": "gossip",
		}),
		op(t, sync.OpSaveNote, may1.Add(time.Minute), map[string]any{"client_id": clientID, "body": "No id"}),
	)
	for i, res := range r.Results {
		if res.Status != "rejected" {
			t.Errorf("operation %d was %s (%s), want rejected", i, res.Status, res.Code)
		}
	}
}

// An injury logged offline arrives whole; an edit from a device that never
// heard it was resolved does not reopen it; resolving keeps the first day,
// reopening clears it, and a removal is final.
func TestAnInjuryLoggedOfflineReachesEveryDevice(t *testing.T) {
	f := setup(t)
	clientID, injuryID := ids.New(), ids.New()
	lunge := f.exercise(t, "Walking Lunge")

	start, _ := f.pullFrom(t, "")
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Priya"}),
		op(t, sync.OpSaveInjury, may1.Add(time.Second), injuryDoc(injuryID, clientID, map[string]any{
			// Duplicates and order are the device's business; the server keeps
			// one sorted set, so a replay or a second device is the same row.
			"avoid_categories":   []string{"squat", "lunge", "squat"},
			"avoid_exercise_ids": []ids.ID{lunge, lunge},
		})),
	))
	next, rows := f.pullFrom(t, start.Cursor)
	if len(rows["client_injuries"]) != 1 {
		t.Fatalf("pulled %d injuries, want 1", len(rows["client_injuries"]))
	}
	got := rows["client_injuries"][0]
	if got["id"] != injuryID.String() || got["body_area"] != "knee" || got["side"] != "left" ||
		got["severity"] != float64(2) || got["status"] != "active" || got["onset_on"] != "2026-04-20" ||
		got["resolved_on"] != nil {
		t.Errorf("the injury came back as %v", got)
	}
	cats, _ := json.Marshal(got["avoid_categories"])
	exs, _ := json.Marshal(got["avoid_exercise_ids"])
	if string(cats) != `["lunge","squat"]` || string(exs) != `["`+lunge.String()+`"]` {
		t.Errorf("avoid lists came back as %s and %s", cats, exs)
	}

	// Resolved on the device, then edited by a device that had not heard.
	applied(t, f.push(t,
		op(t, sync.OpSetInjuryStatus, may1.Add(time.Hour), map[string]any{
			"injury_id": injuryID, "status": "resolved", "resolved_on": "2026-04-28",
		}),
		op(t, sync.OpSetInjuryStatus, may1.Add(2*time.Hour), map[string]any{
			"injury_id": injuryID, "status": "resolved", "resolved_on": "2026-04-30",
		}),
		op(t, sync.OpSaveInjury, may1.Add(3*time.Hour), injuryDoc(injuryID, clientID, map[string]any{
			"severity": 1, "status": "active",
		})),
	))
	var injury crm.Injury
	read := func() {
		t.Helper()
		if err := f.tx(t, func(tx pgx.Tx) error {
			var err error
			injury, err = f.deps.CRM.GetInjury(context.Background(), tx, injuryID)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	read()
	if injury.Status != crm.InjuryResolved || injury.ResolvedOn == nil || injury.ResolvedOn.String() != "2026-04-28" ||
		injury.Severity != 1 {
		t.Errorf("after resolving twice and a stale edit the injury is %s on %v severity %d, want resolved on 2026-04-28 severity 1",
			injury.Status, injury.ResolvedOn, injury.Severity)
	}

	// It flares up: back to active, and the resolved day goes with it.
	applied(t, f.push(t, op(t, sync.OpSetInjuryStatus, may1.Add(4*time.Hour), map[string]any{
		"injury_id": injuryID, "status": "active",
	})))
	read()
	if injury.Status != crm.InjuryActive || injury.ResolvedOn != nil {
		t.Errorf("reopened injury is %s resolved %v", injury.Status, injury.ResolvedOn)
	}
	_, rows = f.pullFrom(t, next.Cursor)
	if len(rows["client_injuries"]) != 1 || rows["client_injuries"][0]["status"] != "active" {
		t.Errorf("the flare-up did not reach the pull: %v", rows["client_injuries"])
	}

	// Removed, then saved again from a stale device: it stays removed.
	applied(t, f.push(t,
		op(t, sync.OpSaveInjury, may1.Add(5*time.Hour), injuryDoc(injuryID, clientID, map[string]any{"deleted": true})),
		op(t, sync.OpSaveInjury, may1.Add(6*time.Hour), injuryDoc(injuryID, clientID, nil)),
	))
	var listed []crm.Injury
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		listed, err = f.deps.CRM.InjuriesFor(context.Background(), tx, clientID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(listed) != 0 {
		t.Errorf("a removed injury came back: %+v", listed)
	}
}

// Trainers east of the server are already on tomorrow's date for the first
// hours of their day: an injury that started "today" there is not in the
// future, and resolving it keeps their date, not the server's.
func TestAnInjuryKeepsTheTrainersOwnDate(t *testing.T) {
	f := setup(t)
	f.clock.T = time.Date(2026, time.May, 1, 22, 0, 0, 0, time.UTC) // 1 am on 2 May in Bahrain
	clientID, injuryID, healed := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, f.clock.T, map[string]any{"id": clientID, "full_name": "Huda"}),
		op(t, sync.OpSaveInjury, f.clock.T, injuryDoc(injuryID, clientID, map[string]any{"onset_on": "2026-05-02"})),
		op(t, sync.OpSetInjuryStatus, f.clock.T, map[string]any{
			"injury_id": injuryID, "status": "resolved", "resolved_on": "2026-05-02",
		}),
		// A wildly wrong clock is still held to today.
		op(t, sync.OpSaveInjury, f.clock.T, injuryDoc(healed, clientID, map[string]any{
			"status": "resolved", "resolved_on": "2027-01-01",
		})),
	))
	if err := f.tx(t, func(tx pgx.Tx) error {
		for id, want := range map[ids.ID]string{injuryID: "2026-05-02", healed: "2026-05-01"} {
			got, err := f.deps.CRM.GetInjury(context.Background(), tx, id)
			if err != nil {
				return err
			}
			if got.ResolvedOn == nil || got.ResolvedOn.String() != want {
				t.Errorf("resolved on %v, want %s", got.ResolvedOn, want)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// An injury the server cannot keep is refused, not stored half-right.
func TestAnInjuryIsRefusedWhenItCannotBeKept(t *testing.T) {
	f := setup(t)
	clientID := ids.New()
	applied(t, f.push(t, op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Ada"})))
	cases := []map[string]any{
		{"body_area": "spleen"},
		{"side": "middle"},
		{"severity": 4},
		{"title": " "},
		{"avoid_categories": []string{"twerk"}},
		{"avoid_exercise_ids": []ids.ID{ids.New()}},
		{"onset_on": "2026-06-01"}, // after the fixture's today
	}
	ops := make([]sync.Operation, 0, len(cases))
	for _, c := range cases {
		ops = append(ops, op(t, sync.OpSaveInjury, may1, injuryDoc(ids.New(), clientID, c)))
	}
	r := f.push(t, ops...)
	for i, res := range r.Results {
		if res.Status != "rejected" {
			t.Errorf("case %v was %s (%s), want rejected", cases[i], res.Status, res.Code)
		}
	}
}

// Another practice cannot see, write over or resolve one practice's notes
// and injuries, and a portal session cannot read the trainer's notes at all.
func TestNotesAndInjuriesAreTenantIsolated(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID, noteID, injuryID := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Priya"}),
		op(t, sync.OpSaveNote, may1.Add(time.Second), map[string]any{"id": noteID, "client_id": clientID, "body": "Private"}),
		op(t, sync.OpSaveInjury, may1.Add(time.Second), injuryDoc(injuryID, clientID, nil)),
	))

	other := ids.New()
	owner := testsupport.OpenOwner(t)
	if _, err := owner.Raw().Exec(ctx,
		`INSERT INTO tenants (id, name, default_currency) VALUES ($1, 'Other Gym', 'EUR')`, other); err != nil {
		t.Fatal(err)
	}
	otherClient := ids.New()
	if err := f.pool.InTenantTx(ctx, other, func(tx pgx.Tx) error {
		result, err := f.sync.Push(ctx, tx, other, f.deps, []sync.Operation{
			op(t, sync.OpSaveNote, may1, map[string]any{"id": ids.New(), "client_id": clientID, "body": "Hi"}),
			op(t, sync.OpCreateClient, may1.Add(time.Second), map[string]any{"id": otherClient, "full_name": "Sam"}),
			op(t, sync.OpSaveNote, may1.Add(2*time.Second), map[string]any{"id": noteID, "client_id": otherClient, "body": "Mine now"}),
			op(t, sync.OpDeleteNote, may1.Add(3*time.Second), map[string]any{"note_id": noteID}),
			op(t, sync.OpSaveInjury, may1.Add(4*time.Second), injuryDoc(injuryID, otherClient, nil)),
			op(t, sync.OpSetInjuryStatus, may1.Add(5*time.Second), map[string]any{"injury_id": injuryID, "status": "resolved"}),
		}, nil)
		if err != nil {
			return err
		}
		want := []string{"rejected", "applied", "conflict", "rejected", "conflict", "rejected"}
		for i, r := range result.Results {
			if r.Status != want[i] {
				t.Errorf("operation %d (%s) was %s (%s), want %s", i, r.Type, r.Status, r.Code, want[i])
			}
		}
		pulled, err := f.sync.Pull(ctx, tx, nil, 0)
		if err != nil {
			return err
		}
		for _, c := range pulled.Changes {
			if (c.Collection == "client_notes" || c.Collection == "client_injuries") && len(c.Rows) > 0 {
				t.Errorf("another practice pulled %d %s", len(c.Rows), c.Collection)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// The portal is the client's own view; the coach's notes and the injury
	// log are not in it.
	if err := f.pool.InPortalTx(ctx, f.tenantID, clientID, func(tx pgx.Tx) error {
		var notes, injuries int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM client_notes`).Scan(&notes); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM client_injuries`).Scan(&injuries); err != nil {
			return err
		}
		if notes != 0 || injuries != 0 {
			t.Errorf("a portal session reads %d notes and %d injuries, want none", notes, injuries)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if err := f.tx(t, func(tx pgx.Tx) error {
		n, err := f.deps.CRM.GetNote(ctx, tx, noteID)
		if err != nil {
			return err
		}
		if n.Body != "Private" || n.ClientID != clientID {
			t.Errorf("the note changed under another practice: %+v", n)
		}
		i, err := f.deps.CRM.GetInjury(ctx, tx, injuryID)
		if err != nil {
			return err
		}
		if i.Status != crm.InjuryActive {
			t.Errorf("another practice resolved the injury: %s", i.Status)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Assigning a programme warns about every prescription the client's current
// injuries rule out, by movement pattern or by name; a resolved injury warns
// about nothing.
func TestAssigningAProgrammeWarnsAboutCurrentInjuries(t *testing.T) {
	f := setup(t)
	squat, bench, press := f.exercise(t, "Back Squat"), f.exercise(t, "Bench Press"), f.exercise(t, "Overhead Press")
	clientID, programID, blockID, dayA := ids.New(), ids.New(), ids.New(), ids.New()
	rxSquat, rxBench, rxPress := ids.New(), ids.New(), ids.New()
	knee, shoulder := ids.New(), ids.New()

	result := f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Dana"}),
		op(t, sync.OpSaveProgram, may1.Add(time.Second), programDoc(programID, blockID, "Full Body",
			day(dayA, "Day A",
				rx{"id": rxSquat, "exercise_id": squat, "target_sets": 3, "sort_order": 0},
				rx{"id": rxBench, "exercise_id": bench, "target_sets": 3, "sort_order": 1},
				rx{"id": rxPress, "exercise_id": press, "target_sets": 3, "sort_order": 2},
			))),
		op(t, sync.OpSaveInjury, may1.Add(2*time.Second), injuryDoc(knee, clientID, nil)),
		op(t, sync.OpSaveInjury, may1.Add(2*time.Second), injuryDoc(shoulder, clientID, map[string]any{
			"body_area": "shoulder", "title": "Impingement", "avoid_categories": []string{},
			"avoid_exercise_ids": []ids.ID{press}, "status": "recovering", "severity": 1,
		})),
		op(t, sync.OpAssignProgram, may1.Add(3*time.Second), map[string]any{
			"id": ids.New(), "program_id": programID, "client_id": clientID,
		}),
	)
	applied(t, result)
	var a programming.Assignment
	if err := json.Unmarshal(result.Results[4].Result, &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Warnings) != 2 {
		t.Fatalf("got %d warnings, want the squat and the press: %+v", len(a.Warnings), a.Warnings)
	}
	if w := a.Warnings[0]; w.PrescriptionID != rxSquat || w.InjuryID != knee || w.Reason != "pattern" ||
		w.Category != "squat" || w.DayName != "Day A" {
		t.Errorf("first warning is %+v", w)
	}
	if w := a.Warnings[1]; w.PrescriptionID != rxPress || w.InjuryID != shoulder || w.Reason != "exercise" {
		t.Errorf("second warning is %+v", w)
	}

	// Both heal: assigning again warns about nothing.
	result = f.push(t,
		op(t, sync.OpSetInjuryStatus, may1.Add(time.Hour), map[string]any{"injury_id": knee, "status": "resolved"}),
		op(t, sync.OpSetInjuryStatus, may1.Add(time.Hour), map[string]any{"injury_id": shoulder, "status": "resolved"}),
		op(t, sync.OpAssignProgram, may1.Add(2*time.Hour), map[string]any{
			"id": ids.New(), "program_id": programID, "client_id": clientID,
		}),
	)
	applied(t, result)
	a = programming.Assignment{}
	if err := json.Unmarshal(result.Results[2].Result, &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Warnings) != 0 {
		t.Errorf("resolved injuries still warn: %+v", a.Warnings)
	}
}
