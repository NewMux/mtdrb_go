//go:build integration

package sync_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// ---------------------------------------------------------------------------
// Goals, offline
// ---------------------------------------------------------------------------

func goalDoc(id, clientID ids.ID, extra map[string]any) map[string]any {
	doc := map[string]any{
		"id": id, "client_id": clientID, "kind": "lose_weight", "metric": "body_weight",
		"title": "Lose 6 kg", "baseline_value": 88000, "target_value": 82000,
		"starts_on": "2026-05-01", "target_date": "2026-08-01",
	}
	for k, v := range extra {
		doc[k] = v
	}
	return doc
}

// A client added and given a goal with no signal reach the server in one
// batch under the ids the device minted; an edit, the achievement and the
// removal each reach every other device through the pull.
func TestAGoalSetOfflineReachesEveryDevice(t *testing.T) {
	f := setup(t)
	clientID, goalID := ids.New(), ids.New()
	squat := f.exercise(t, "Back Squat")

	start, _ := f.pullFrom(t, "")
	cursor := start.Cursor

	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Morgan"}),
		op(t, sync.OpSaveGoal, may1.Add(time.Second), goalDoc(goalID, clientID, nil)),
		op(t, sync.OpSaveGoal, may1.Add(2*time.Second), map[string]any{
			"id": ids.New(), "client_id": clientID, "kind": "get_stronger", "metric": "lift_1rm",
			"exercise_id": squat, "title": "Squat 100 kg", "target_value": 100000,
		}),
	))

	next, rows := f.pullFrom(t, cursor)
	goals := rows["client_goals"]
	if len(goals) != 2 {
		t.Fatalf("pulled %d goals, want 2", len(goals))
	}
	var weight, lift map[string]any
	for _, g := range goals {
		if g["id"] == goalID.String() {
			weight = g
		} else {
			lift = g
		}
	}
	if weight == nil || weight["client_id"] != clientID.String() {
		t.Fatalf("the goal did not keep the device's ids: %v", weight)
	}
	if weight["direction"] != "decrease" || weight["target_value"] != float64(82000) ||
		weight["target_date"] != "2026-08-01" || weight["status"] != "active" {
		t.Errorf("weight goal came back as %v", weight)
	}
	if lift["exercise_id"] != squat.String() || lift["direction"] != "increase" || lift["starts_on"] != "2026-05-01" {
		t.Errorf("lift goal came back as %v", lift)
	}
	if _, leaked := weight["tenant_id"]; leaked {
		t.Error("the projection sends tenant_id")
	}

	// An edit is the whole goal again, last write wins; marking it achieved
	// is its own operation.
	applied(t, f.push(t,
		op(t, sync.OpSaveGoal, may1.Add(time.Hour), goalDoc(goalID, clientID, map[string]any{
			"title": "Lose 8 kg for June", "target_value": 80000,
		})),
		op(t, sync.OpSetGoalStatus, may1.Add(2*time.Hour), map[string]any{"goal_id": goalID, "status": "achieved"}),
	))
	_, rows = f.pullFrom(t, next.Cursor)
	if len(rows["client_goals"]) != 1 {
		t.Fatalf("pulled %d goals after the edit, want 1", len(rows["client_goals"]))
	}
	edited := rows["client_goals"][0]
	if edited["title"] != "Lose 8 kg for June" || edited["status"] != "achieved" || edited["achieved_at"] == nil {
		t.Errorf("the edit and the achievement did not both arrive: %v", edited)
	}

	// A device that never heard of the achievement saves an edit: the goal
	// stays achieved rather than being quietly reopened.
	applied(t, f.push(t, op(t, sync.OpSaveGoal, may1.Add(3*time.Hour), goalDoc(goalID, clientID, map[string]any{
		"title": "Lose 8 kg", "status": "active",
	}))))
	var g crm.Goal
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		g, err = f.deps.CRM.GetGoal(context.Background(), tx, goalID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if g.Status != crm.GoalAchieved || g.Title != "Lose 8 kg" {
		t.Errorf("after a stale edit the goal is %s %q, want achieved with the new title", g.Status, g.Title)
	}

	// Removed: the row comes back with deleted_at, so the device drops it.
	removed := goalDoc(goalID, clientID, map[string]any{"deleted": true})
	result := f.push(t, op(t, sync.OpSaveGoal, may1.Add(4*time.Hour), removed))
	applied(t, result)
	_, rows = f.pullFrom(t, next.Cursor)
	if len(rows["client_goals"]) != 1 || rows["client_goals"][0]["deleted_at"] == nil {
		t.Errorf("the removal did not reach the pull: %v", rows["client_goals"])
	}
}

// Marking a goal achieved twice — a replay with a new operation id, or a
// second device — keeps the first moment it was achieved.
func TestAchievingTwiceKeepsTheFirstDate(t *testing.T) {
	f := setup(t)
	clientID, goalID := ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Dana"}),
		op(t, sync.OpSaveGoal, may1.Add(time.Second), goalDoc(goalID, clientID, nil)),
		op(t, sync.OpSetGoalStatus, may1.Add(2*time.Second), map[string]any{
			"goal_id": goalID, "status": "achieved", "achieved_on": "2026-04-10",
		}),
		op(t, sync.OpSetGoalStatus, may1.Add(3*time.Second), map[string]any{
			"goal_id": goalID, "status": "achieved", "achieved_on": "2026-04-20",
		}),
	))
	var g crm.Goal
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		g, err = f.deps.CRM.GetGoal(context.Background(), tx, goalID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if g.AchievedAt == nil || g.AchievedAt.Format("2006-01-02") != "2026-04-10" {
		t.Errorf("achieved_at = %v, want the first date, 2026-04-10", g.AchievedAt)
	}

	// Reopened, it loses the date; abandoned, it has none.
	applied(t, f.push(t, op(t, sync.OpSetGoalStatus, may1.Add(time.Hour), map[string]any{
		"goal_id": goalID, "status": "abandoned",
	})))
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		g, err = f.deps.CRM.GetGoal(context.Background(), tx, goalID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if g.Status != crm.GoalAbandoned || g.AchievedAt != nil {
		t.Errorf("abandoned goal is %s with achieved_at %v", g.Status, g.AchievedAt)
	}
}

// Goals that cannot be measured or drawn are refused, each with the field
// that is wrong, and refused alone: the rest of the batch still applies.
func TestAnUnmeasurableGoalIsRejected(t *testing.T) {
	f := setup(t)
	clientID := ids.New()
	applied(t, f.push(t, op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Leo"})))

	cases := map[string]map[string]any{
		"lift without its lift":   {"kind": "get_stronger", "metric": "lift_1rm", "target_value": 100000},
		"waist without the site":  {"metric": "circumference", "target_value": 800},
		"run without a distance":  {"kind": "endurance", "metric": "distance_time", "target_value": 1800},
		"deadline before start":   {"starts_on": "2026-05-10", "target_date": "2026-05-01"},
		"unknown kind":            {"kind": "be_happy"},
		"no title":                {"title": "  "},
		"kilograms not grams":     {"baseline_value": 88, "target_value": 900000},
		"target equals baseline":  {"baseline_value": 82000, "target_value": 82000},
		"an exercise not in here": {"kind": "get_stronger", "metric": "lift_1rm", "exercise_id": ids.New(), "target_value": 1},
	}
	for name, extra := range cases {
		result := f.push(t,
			op(t, sync.OpSaveGoal, may1, goalDoc(ids.New(), clientID, extra)),
			op(t, sync.OpSaveGoal, may1.Add(time.Second), goalDoc(ids.New(), clientID, nil)),
		)
		if result.Results[0].Status != "rejected" {
			t.Errorf("%s: %s (%s), want rejected", name, result.Results[0].Status, result.Results[0].Message)
		}
		if result.Results[1].Status != "applied" {
			t.Errorf("%s: the valid goal behind it was %s", name, result.Results[1].Status)
		}
	}
}

// Another practice can neither give this practice's client a goal, nor take
// over one of its goal ids, nor see its goals.
func TestGoalsAreTenantIsolated(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID, goalID := ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Priya"}),
		op(t, sync.OpSaveGoal, may1.Add(time.Second), goalDoc(goalID, clientID, nil)),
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
			// A goal on the first practice's client.
			op(t, sync.OpSaveGoal, may1, goalDoc(ids.New(), clientID, nil)),
			// Its own client, but the first practice's goal id.
			op(t, sync.OpCreateClient, may1.Add(time.Second), map[string]any{"id": otherClient, "full_name": "Sam"}),
			op(t, sync.OpSaveGoal, may1.Add(2*time.Second), goalDoc(goalID, otherClient, nil)),
			// The first practice's goal, marked achieved.
			op(t, sync.OpSetGoalStatus, may1.Add(3*time.Second), map[string]any{"goal_id": goalID, "status": "achieved"}),
		}, nil)
		if err != nil {
			return err
		}
		want := []string{"rejected", "applied", "conflict", "rejected"}
		for i, r := range result.Results {
			if r.Status != want[i] {
				t.Errorf("operation %d (%s) was %s (%s), want %s", i, r.Type, r.Status, r.Code, want[i])
			}
		}
		if result.Results[2].Code != "id_already_used" {
			t.Errorf("a reused goal id came back as %q, want id_already_used", result.Results[2].Code)
		}

		pulled, err := f.sync.Pull(ctx, tx, nil, 0)
		if err != nil {
			return err
		}
		for _, c := range pulled.Changes {
			if c.Collection == "client_goals" && len(c.Rows) > 0 {
				t.Errorf("another practice pulled %d goals", len(c.Rows))
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// The first practice's goal is untouched.
	var g crm.Goal
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		g, err = f.deps.CRM.GetGoal(ctx, tx, goalID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if g.Status != crm.GoalActive || g.ClientID != clientID {
		t.Errorf("the goal changed under another practice: %+v", g)
	}
}

// A goal is achieved when the trainer marked it, not when the device next
// found signal: the moment the device sends, or else the moment it queued the
// operation. A moment ahead of the server's clock (a fast phone) is now.
func TestAGoalIsAchievedWhenTheTrainerMarkedIt(t *testing.T) {
	f := setup(t)
	clientID := ids.New()
	sent, queued, ahead := ids.New(), ids.New(), ids.New()
	marked := may1.Add(-26 * time.Hour).Add(17 * time.Minute)
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1.Add(-48*time.Hour), map[string]any{"id": clientID, "full_name": "Noor"}),
		op(t, sync.OpSaveGoal, may1.Add(-47*time.Hour), goalDoc(sent, clientID, map[string]any{"starts_on": "2026-04-01"})),
		op(t, sync.OpSaveGoal, may1.Add(-47*time.Hour), goalDoc(queued, clientID, map[string]any{"starts_on": "2026-04-01"})),
		op(t, sync.OpSaveGoal, may1.Add(-47*time.Hour), goalDoc(ahead, clientID, map[string]any{"starts_on": "2026-04-01"})),
		op(t, sync.OpSetGoalStatus, may1.Add(-2*time.Hour), map[string]any{
			"goal_id": sent, "status": "achieved", "achieved_at": marked.Format(time.RFC3339),
		}),
		op(t, sync.OpSetGoalStatus, marked, map[string]any{"goal_id": queued, "status": "achieved"}),
		op(t, sync.OpSetGoalStatus, may1.Add(-time.Hour), map[string]any{
			"goal_id": ahead, "status": "achieved", "achieved_at": may1.Add(72 * time.Hour).Format(time.RFC3339),
		}),
	))
	want := map[ids.ID]time.Time{sent: marked, queued: marked, ahead: may1}
	for id, at := range want {
		var g crm.Goal
		if err := f.tx(t, func(tx pgx.Tx) error {
			var err error
			g, err = f.deps.CRM.GetGoal(context.Background(), tx, id)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if g.AchievedAt == nil || !g.AchievedAt.Equal(at) {
			t.Errorf("achieved_at = %v, want %v", g.AchievedAt, at)
		}
	}
}

// Removing a goal is final. A save queued on a device that had not heard of
// the removal does not bring it back, and a removal goes through even when
// the rest of the document would no longer pass the checks.
func TestARemovedGoalStaysRemoved(t *testing.T) {
	f := setup(t)
	clientID, goalID := ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Omar"}),
		op(t, sync.OpSaveGoal, may1.Add(time.Second), goalDoc(goalID, clientID, nil)),
		// Removed with a document that no longer passes (a stale title, a
		// lift with no lift): the removal still applies.
		op(t, sync.OpSaveGoal, may1.Add(2*time.Second), goalDoc(goalID, clientID, map[string]any{
			"metric": "lift_1rm", "title": " ", "deleted": true,
		})),
		// Another device's edit, queued before it heard of the removal.
		op(t, sync.OpSaveGoal, may1.Add(3*time.Second), goalDoc(goalID, clientID, map[string]any{
			"title": "Lose 7 kg",
		})),
		// And a replay of the removal.
		op(t, sync.OpSaveGoal, may1.Add(4*time.Second), goalDoc(goalID, clientID, map[string]any{"deleted": true})),
	))
	var deleted *time.Time
	var title string
	if err := f.tx(t, func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(),
			`SELECT deleted_at, title FROM client_goals WHERE id = $1`, goalID).Scan(&deleted, &title)
	}); err != nil {
		t.Fatal(err)
	}
	if deleted == nil || title != "Lose 6 kg" {
		t.Errorf("after a stale edit the goal is deleted_at=%v title=%q, want still removed and unchanged", deleted, title)
	}
	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := f.deps.CRM.GetGoal(context.Background(), tx, goalID)
		return err
	}); err == nil {
		t.Error("a removed goal can still be read")
	}
}
