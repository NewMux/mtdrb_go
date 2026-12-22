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
// Intake, offline
// ---------------------------------------------------------------------------

func parqAnswers(yes ...string) []map[string]any {
	flagged := map[string]bool{}
	for _, q := range yes {
		flagged[q] = true
	}
	out := []map[string]any{}
	for _, q := range crm.StandardParQQuestions {
		out = append(out, map[string]any{"question": string(q), "yes": flagged[string(q)]})
	}
	return out
}

const signatureStrokes = "M10 40 L20 35 L30 42 Q40 50 50 38 M60 30 L70 45"

func byID(rows []map[string]any, id ids.ID) map[string]any {
	for _, r := range rows {
		if r["id"] == id.String() {
			return r
		}
	}
	return nil
}

// A new client taken through the whole intake on a gym floor with no signal —
// contact details, the PAR-Q, a doctor's clearance, the practice's first
// waiver and the client's signature on it, a first measurement — reaches the
// server in one batch under the device's ids and comes back to every device.
func TestAnIntakeDoneOfflineReachesEveryDevice(t *testing.T) {
	f := setup(t)
	clientID, parqID, waiverID, signatureID := ids.New(), ids.New(), ids.New(), ids.New()
	start, _ := f.pullFrom(t, "")
	answeredAt := may1.Add(-2 * time.Hour)

	result := f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{
			"id": clientID, "full_name": "Dana Rivers", "phone": "+971 50 123 4567",
			"date_of_birth": "1990-04-02", "emergency_contact_name": "Sam Rivers",
			"emergency_contact_phone": "+971 50 765 4321", "status": "active",
		}),
		op(t, sync.OpSubmitParQ, may1.Add(time.Second), map[string]any{
			"id": parqID, "client_id": clientID, "answers": parqAnswers("bone_or_joint_problem"),
			"completed_at": answeredAt,
		}),
		op(t, sync.OpClearParQ, may1.Add(2*time.Second), map[string]any{
			"response_id": parqID, "client_id": clientID, "cleared_at": may1.Add(-time.Hour),
		}),
		op(t, sync.OpPublishWaiver, may1.Add(3*time.Second), map[string]any{
			"id": waiverID, "title": "Training Agreement", "body": "I take part at my own risk.",
		}),
		op(t, sync.OpSignWaiver, may1.Add(4*time.Second), map[string]any{
			"id": signatureID, "waiver_id": waiverID, "client_id": clientID,
			"signed_name": "Dana Rivers", "signature_svg": signatureStrokes,
		}),
		op(t, sync.OpRecordBiometrics, may1.Add(5*time.Second), map[string]any{
			"client_id": clientID, "measured_on": "2026-05-01", "weight_grams": 88000,
			"circumferences": map[string]int{"waist": 920},
		}),
	)
	applied(t, result)

	_, rows := f.pullFrom(t, start.Cursor)
	client := byID(rows["clients"], clientID)
	if client == nil || client["emergency_contact_name"] != "Sam Rivers" || client["date_of_birth"] != "1990-04-02" {
		t.Fatalf("the client came back as %v", client)
	}
	if tags, ok := client["tag_ids"].([]any); !ok || len(tags) != 0 {
		t.Errorf("tag_ids = %v, want an empty list", client["tag_ids"])
	}

	parq := byID(rows["parq_responses"], parqID)
	if parq == nil || parq["requires_clearance"] != true || parq["cleared_at"] == nil {
		t.Fatalf("the PAR-Q came back as %v", parq)
	}
	completed, _ := time.Parse(time.RFC3339, parq["completed_at"].(string))
	if !completed.Equal(answeredAt) {
		t.Errorf("completed_at = %v, want when the client answered (%v)", completed, answeredAt)
	}
	cleared, _ := time.Parse(time.RFC3339, parq["cleared_at"].(string))
	if !cleared.Equal(may1.Add(-time.Hour)) {
		t.Errorf("cleared_at = %v, want when the trainer recorded it", cleared)
	}

	waiver := byID(rows["waivers"], waiverID)
	if waiver == nil || waiver["body"] != "I take part at my own risk." || waiver["is_active"] != true || waiver["version"] != float64(1) {
		t.Fatalf("the waiver came back as %v", waiver)
	}
	sig := byID(rows["waiver_signatures"], signatureID)
	if sig == nil || sig["drawn"] != true || sig["signed_name"] != "Dana Rivers" || sig["waiver_id"] != waiverID.String() {
		t.Fatalf("the signature came back as %v", sig)
	}
	for _, kept := range []string{"signature_svg", "signed_body", "signed_ip"} {
		if _, leaked := sig[kept]; leaked {
			t.Errorf("the signature projection sends %s", kept)
		}
	}

	// The server holds the evidence: the text as signed and the strokes.
	if err := f.tx(t, func(tx pgx.Tx) error {
		var body, svg string
		if err := tx.QueryRow(context.Background(),
			`SELECT signed_body, signature_svg FROM waiver_signatures WHERE id = $1`, signatureID).Scan(&body, &svg); err != nil {
			return err
		}
		if body != "I take part at my own risk." || svg != signatureStrokes {
			t.Errorf("stored body %q and strokes %q", body, svg)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// The same intake sent again under new operation ids (a rebuilt outbox)
	// converges on the same records rather than adding a second of each.
	again := f.push(t,
		op(t, sync.OpSubmitParQ, may1, map[string]any{"id": parqID, "client_id": clientID, "answers": parqAnswers()}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": waiverID, "title": "Training Agreement", "body": "Other words."}),
		op(t, sync.OpSignWaiver, may1, map[string]any{"id": signatureID, "waiver_id": waiverID, "client_id": clientID, "signed_name": "Dana Rivers"}),
	)
	applied(t, again)
	if err := f.tx(t, func(tx pgx.Tx) error {
		var parqs, waivers, sigs int
		ctx := context.Background()
		_ = tx.QueryRow(ctx, `SELECT count(*) FROM parq_responses`).Scan(&parqs)
		_ = tx.QueryRow(ctx, `SELECT count(*) FROM waivers`).Scan(&waivers)
		_ = tx.QueryRow(ctx, `SELECT count(*) FROM waiver_signatures`).Scan(&sigs)
		if parqs != 1 || waivers != 1 || sigs != 1 {
			t.Errorf("after a resend: %d PAR-Qs, %d waivers, %d signatures; want one of each", parqs, waivers, sigs)
		}
		r, err := f.deps.CRM.LatestParQ(ctx, tx, clientID)
		if err != nil {
			return err
		}
		if !r.RequiresClearance {
			t.Error("a resend rewrote the answers")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// The PAR-Q's follow-up detail is medical free text, so it stays off devices
// (ADR 0003): the pull sends the answers without it, and the offline
// operation does not carry it at all.
func TestPARQDetailStaysOffDevices(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	var clientID ids.ID
	if err := f.tx(t, func(tx pgx.Tx) error {
		c, err := f.deps.CRM.Create(ctx, tx, f.tenantID, crm.CreateInput{FullName: "Leo"})
		if err != nil {
			return err
		}
		clientID = c.ID
		answers := []crm.ParQAnswer{}
		for _, q := range crm.StandardParQQuestions {
			answers = append(answers, crm.ParQAnswer{Question: q, Yes: q == crm.ParQBoneJointProblem,
				Detail: map[bool]string{true: "Torn meniscus, left knee, 2024"}[q == crm.ParQBoneJointProblem]})
		}
		_, err = f.deps.CRM.SubmitParQ(ctx, tx, f.tenantID, clientID, answers)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	_, rows := f.pullFrom(t, "")
	if len(rows["parq_responses"]) != 1 {
		t.Fatalf("pulled %d PAR-Qs", len(rows["parq_responses"]))
	}
	answers, _ := rows["parq_responses"][0]["answers"].([]any)
	if len(answers) != len(crm.StandardParQQuestions) {
		t.Fatalf("answers = %v", rows["parq_responses"][0]["answers"])
	}
	for i, a := range answers {
		answer := a.(map[string]any)
		if _, leaked := answer["detail"]; leaked {
			t.Errorf("answer %d sends its detail: %v", i, answer)
		}
		if answer["question"] != string(crm.StandardParQQuestions[i]) {
			t.Errorf("answer %d is %v, want the questions in order", i, answer["question"])
		}
	}

	// Offline, a detail sent anyway is not stored.
	parqID := ids.New()
	withDetail := parqAnswers("heart_condition")
	withDetail[0]["detail"] = "Arrhythmia"
	applied(t, f.push(t, op(t, sync.OpSubmitParQ, may1, map[string]any{"id": parqID, "client_id": clientID, "answers": withDetail})))
	if err := f.tx(t, func(tx pgx.Tx) error {
		var raw string
		if err := tx.QueryRow(ctx, `SELECT answers::text FROM parq_responses WHERE id = $1`, parqID).Scan(&raw); err != nil {
			return err
		}
		if contains(raw, "Arrhythmia") {
			t.Errorf("the offline PAR-Q stored its detail: %s", raw)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// A PAR-Q is all seven questions, and a drawn signature is path data and
// nothing else: either refused leaves nothing behind.
func TestIntakeRefusesWhatCannotBeKept(t *testing.T) {
	f := setup(t)
	clientID, waiverID := ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Ana"}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": waiverID, "title": "Waiver", "body": "Text."}),
	))
	result := f.push(t,
		op(t, sync.OpSubmitParQ, may1, map[string]any{"id": ids.New(), "client_id": clientID, "answers": parqAnswers()[:3]}),
		op(t, sync.OpSignWaiver, may1, map[string]any{
			"id": ids.New(), "waiver_id": waiverID, "client_id": clientID, "signed_name": "Ana",
			"signature_svg": `M0 0"/><script>alert(1)</script>`,
		}),
		op(t, sync.OpSignWaiver, may1, map[string]any{"id": ids.New(), "waiver_id": waiverID, "client_id": clientID, "signed_name": "  "}),
		op(t, sync.OpSignWaiver, may1, map[string]any{"id": ids.New(), "waiver_id": ids.New(), "client_id": clientID, "signed_name": "Ana"}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": ids.New(), "title": "Waiver", "body": " "}),
	)
	for i, r := range result.Results {
		if r.Status != "rejected" {
			t.Errorf("operation %d (%s) was %s (%s), want rejected", i, r.Type, r.Status, r.Code)
		}
	}
	if err := f.tx(t, func(tx pgx.Tx) error {
		var n int
		_ = tx.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM parq_responses) + (SELECT count(*) FROM waiver_signatures)`).Scan(&n)
		if n != 0 {
			t.Errorf("%d PAR-Qs and signatures were kept from refused operations", n)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Two devices each have the client sign the same waiver with no signal. The
// second to sync is told the first signature stands, not refused: the client
// has signed, which is what both trainers recorded.
func TestASecondSignatureOnAnotherDeviceConverges(t *testing.T) {
	f := setup(t)
	clientID, waiverID, first := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Ana"}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": waiverID, "title": "Waiver", "body": "Text."}),
		op(t, sync.OpSignWaiver, may1, map[string]any{"id": first, "waiver_id": waiverID, "client_id": clientID, "signed_name": "Ana"}),
	))
	result := f.push(t, op(t, sync.OpSignWaiver, may1.Add(time.Minute), map[string]any{
		"id": ids.New(), "waiver_id": waiverID, "client_id": clientID, "signed_name": "Ana K",
	}))
	applied(t, result)
	if !contains(string(result.Results[0].Result), first.String()) {
		t.Errorf("the second signature answered %s, want the first (%s)", result.Results[0].Result, first)
	}
}

// A revised waiver is a new version; the old one is retired on every device,
// and a client who signed it still has their signature on the old text.
func TestARevisedWaiverRetiresTheOldVersionEverywhere(t *testing.T) {
	f := setup(t)
	v1, v2, clientID := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Ana"}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": v1, "title": "Training Agreement", "body": "First words."}),
		op(t, sync.OpSignWaiver, may1, map[string]any{"id": ids.New(), "waiver_id": v1, "client_id": clientID, "signed_name": "Ana"}),
	))
	start, _ := f.pullFrom(t, "")
	applied(t, f.push(t, op(t, sync.OpPublishWaiver, may1.Add(time.Hour), map[string]any{
		"id": v2, "title": "training agreement", "body": "Better words.",
	})))
	_, rows := f.pullFrom(t, start.Cursor)
	old, revised := byID(rows["waivers"], v1), byID(rows["waivers"], v2)
	if old == nil || old["is_active"] != false {
		t.Errorf("the old version came back as %v, want it retired", old)
	}
	if revised == nil || revised["is_active"] != true || revised["version"] != float64(2) {
		t.Errorf("the revision came back as %v", revised)
	}
}

// An edit sends only what changed: two devices editing different fields both
// keep their edit, null clears a field, and archiving is an edit of the status.
func TestAClientEditChangesOnlyWhatWasSent(t *testing.T) {
	f := setup(t)
	clientID := ids.New()
	applied(t, f.push(t, op(t, sync.OpCreateClient, may1, map[string]any{
		"id": clientID, "full_name": "Dana", "phone": "+971 50 000 0000", "email": "dana@example.com",
		"default_rate_minor": 25000, "allow_overdraft": true, "notes": "Left knee",
	})))
	applied(t, f.push(t,
		// Device A corrects the phone; device B archives and clears the rate.
		op(t, sync.OpUpdateClient, may1.Add(time.Minute), map[string]any{"client_id": clientID, "phone": "+971 50 123 4567"}),
		op(t, sync.OpUpdateClient, may1.Add(2*time.Minute), map[string]any{
			"client_id": clientID, "status": "archived", "default_rate_minor": nil, "emergency_contact_name": "Sam",
		}),
		// An app from before full edits sends null for what it did not change.
		op(t, sync.OpUpdateClient, may1.Add(3*time.Minute), map[string]any{"client_id": clientID, "full_name": nil, "notes": "Left knee, improving"}),
	))
	var c crm.Client
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		c, err = f.deps.CRM.Get(context.Background(), tx, clientID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if c.FullName != "Dana" || c.Phone == nil || *c.Phone != "+971 50 123 4567" || c.Email == nil ||
		c.Status != crm.StatusArchived || c.DefaultRateMinor != nil || c.AllowOverdraft == nil || !*c.AllowOverdraft ||
		c.EmergencyContactName == nil || *c.EmergencyContactName != "Sam" || c.Notes != "Left knee, improving" {
		t.Errorf("after the edits: %+v", c)
	}

	// An unknown status is refused, not stored.
	result := f.push(t, op(t, sync.OpUpdateClient, may1, map[string]any{"client_id": clientID, "status": "gone"}))
	if result.Results[0].Status != "rejected" {
		t.Errorf("an unknown status was %s", result.Results[0].Status)
	}
}

// Tags travel: created, assigned, renamed and removed offline, each reaches
// the other devices — the client's own row carries its tags, and a removed
// tag leaves a tombstone and the clients that had it.
func TestTagsSyncAndRemovalReachesClients(t *testing.T) {
	f := setup(t)
	clientID, vip, rehab := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Dana"}),
		op(t, sync.OpSaveTag, may1.Add(time.Second), map[string]any{"id": vip, "name": "VIP", "colour": "#FF9500"}),
		op(t, sync.OpSaveTag, may1.Add(2*time.Second), map[string]any{"id": rehab, "name": "Rehab"}),
		op(t, sync.OpSetClientTags, may1.Add(3*time.Second), map[string]any{"client_id": clientID, "tag_ids": []ids.ID{vip, rehab}}),
	))
	start, rows := f.pullFrom(t, "")
	if len(rows["tags"]) != 2 {
		t.Fatalf("pulled %d tags", len(rows["tags"]))
	}
	if tagged := byID(rows["clients"], clientID)["tag_ids"].([]any); len(tagged) != 2 {
		t.Fatalf("the client's tags came back as %v", tagged)
	}

	// A name already in use is a conflict for the trainer, not a second tag.
	clash := f.push(t, op(t, sync.OpSaveTag, may1, map[string]any{"id": ids.New(), "name": "vip"}))
	if clash.Results[0].Status != "conflict" || clash.Results[0].Code != "tag_exists" {
		t.Errorf("a duplicate name was %s (%s)", clash.Results[0].Status, clash.Results[0].Code)
	}

	applied(t, f.push(t,
		op(t, sync.OpSaveTag, may1.Add(time.Minute), map[string]any{"id": rehab, "name": "Post-rehab"}),
		op(t, sync.OpDeleteTag, may1.Add(2*time.Minute), map[string]any{"tag_id": vip}),
		// Removed again from a second device: what it wanted, not an error.
		op(t, sync.OpDeleteTag, may1.Add(3*time.Minute), map[string]any{"tag_id": vip}),
		// A rename queued before it heard of the removal brings nothing back.
		op(t, sync.OpSaveTag, may1.Add(4*time.Minute), map[string]any{"id": vip, "name": "VIP Gold"}),
	))
	_, rows = f.pullFrom(t, start.Cursor)
	if gone := byID(rows["tags"], vip); gone == nil || gone["deleted_at"] == nil || gone["name"] != "VIP" {
		t.Errorf("the removed tag came back as %v", gone)
	}
	if renamed := byID(rows["tags"], rehab); renamed == nil || renamed["name"] != "Post-rehab" {
		t.Errorf("the renamed tag came back as %v", renamed)
	}
	client := byID(rows["clients"], clientID)
	if client == nil {
		t.Fatal("removing a tag did not move the client that had it")
	}
	if tagged := client["tag_ids"].([]any); len(tagged) != 1 || tagged[0] != rehab.String() {
		t.Errorf("the client's tags came back as %v", tagged)
	}

	// A removed tag cannot be assigned, and its name is free again.
	refused := f.push(t, op(t, sync.OpSetClientTags, may1, map[string]any{"client_id": clientID, "tag_ids": []ids.ID{vip}}))
	if refused.Results[0].Status != "rejected" {
		t.Errorf("assigning a removed tag was %s", refused.Results[0].Status)
	}
	applied(t, f.push(t, op(t, sync.OpSaveTag, may1, map[string]any{"id": ids.New(), "name": "VIP"})))
}

// Another practice can neither reach this practice's clients through intake
// nor take over its waiver, signature or tag ids.
func TestIntakeIsTenantIsolated(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID, waiverID, tagID, parqID := ids.New(), ids.New(), ids.New(), ids.New()
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Priya"}),
		op(t, sync.OpPublishWaiver, may1, map[string]any{"id": waiverID, "title": "Waiver", "body": "Text."}),
		op(t, sync.OpSaveTag, may1, map[string]any{"id": tagID, "name": "VIP"}),
		op(t, sync.OpSubmitParQ, may1, map[string]any{"id": parqID, "client_id": clientID, "answers": parqAnswers("heart_condition")}),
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
			op(t, sync.OpSubmitParQ, may1, map[string]any{"id": ids.New(), "client_id": clientID, "answers": parqAnswers()}),
			op(t, sync.OpClearParQ, may1, map[string]any{"response_id": parqID, "client_id": clientID}),
			op(t, sync.OpUpdateClient, may1, map[string]any{"client_id": clientID, "full_name": "Hijacked"}),
			op(t, sync.OpCreateClient, may1, map[string]any{"id": otherClient, "full_name": "Sam"}),
			op(t, sync.OpSignWaiver, may1, map[string]any{"id": ids.New(), "waiver_id": waiverID, "client_id": otherClient, "signed_name": "Sam"}),
			op(t, sync.OpPublishWaiver, may1, map[string]any{"id": waiverID, "title": "Mine", "body": "Text."}),
			op(t, sync.OpSaveTag, may1, map[string]any{"id": tagID, "name": "Taken"}),
			op(t, sync.OpSetClientTags, may1, map[string]any{"client_id": otherClient, "tag_ids": []ids.ID{tagID}}),
		}, nil)
		if err != nil {
			return err
		}
		want := []string{"rejected", "rejected", "rejected", "applied", "rejected", "conflict", "conflict", "rejected"}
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
			switch c.Collection {
			case "waivers", "tags", "parq_responses", "waiver_signatures":
				if len(c.Rows) > 0 {
					t.Errorf("another practice pulled %d %s", len(c.Rows), c.Collection)
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if err := f.tx(t, func(tx pgx.Tx) error {
		c, err := f.deps.CRM.Get(ctx, tx, clientID)
		if err != nil {
			return err
		}
		r, err := f.deps.CRM.LatestParQ(ctx, tx, clientID)
		if err != nil {
			return err
		}
		if c.FullName != "Priya" || r.ID != parqID || r.ClearedAt != nil {
			t.Errorf("another practice changed the intake: %+v %+v", c, r)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
