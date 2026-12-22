//go:build integration

package api_test

import (
	"context"
	"encoding/hex"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// secret is in every piece of free text and every contact detail the client
// below has, so that looking for it anywhere in the database finds whatever
// an erasure missed.
const secret = "Zebedee"

// journal is the practice's whole ledger as one value.
func journal(t *testing.T, tenantID string) string {
	t.Helper()
	var out string
	if err := testsupport.OpenOwner(t).Raw().QueryRow(context.Background(), `
		SELECT md5(string_agg(concat_ws('|', l.id, l.entry_id, l.account_id, l.debit_minor, l.credit_minor, e.entry_date, e.memo), ',' ORDER BY l.id))
		  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.tenant_id = $1`, tenantID).Scan(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// mentions lists every table with a row that contains the text, in the open or
// inside a bytea.
func mentions(t *testing.T, text string) []string {
	t.Helper()
	ctx := context.Background()
	db := testsupport.OpenOwner(t).Raw()
	rows, err := db.Query(ctx, `SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, name)
	}
	var found []string
	for _, table := range tables {
		var n int
		if err := db.QueryRow(ctx, fmt.Sprintf(
			`SELECT count(*) FROM %q x WHERE x::text ILIKE '%%' || $1 || '%%' OR x::text LIKE '%%' || $2 || '%%'`, table),
			text, hex.EncodeToString([]byte(text))).Scan(&n); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
		if n > 0 {
			found = append(found, table)
		}
	}
	return found
}

type erasable struct {
	*harness
	session
	client, other, invoice, workout string
	// A session marked before the erasure, and what a phone could book or sign.
	taken, sessionType, waiver string
	shared                     string
}

// newErasable is a practice with one client who has some of everything.
func newErasable(t *testing.T) erasable {
	t.Helper()
	h := newHarness(t)
	s := h.signupSession("sam@erase.test")
	f := erasable{harness: h, session: s, other: h.client(s.access, "Leo")}
	created, ok := http.StatusCreated, http.StatusOK
	post := func(want int, path string, body any) map[string]any {
		t.Helper()
		return h.must(want, http.MethodPost, path, s.access, body)
	}

	f.client = post(created, "/v1/clients", map[string]any{
		"full_name": secret + " Rivers", "email": secret + "@example.com", "phone": "+97333" + secret,
		"date_of_birth": "1990-04-02", "emergency_contact_name": secret + " senior", "emergency_contact_phone": secret,
		"medical_notes": secret + " has asthma", "notes": secret + " likes mornings", "default_rate_minor": 5000,
	})["id"].(string)
	at := "/v1/clients/" + f.client

	tag := post(created, "/v1/clients/tags", map[string]any{"name": "VIP"})["id"].(string)
	h.must(ok, http.MethodPut, at+"/tags", s.access, map[string]any{"tag_ids": []string{tag}})
	answers := []map[string]any{}
	for i, q := range crm.StandardParQQuestions {
		answers = append(answers, map[string]any{"question": string(q), "yes": i == 0, "detail": secret + " knee"})
	}
	post(created, at+"/parq", map[string]any{"answers": answers})
	f.waiver = post(created, "/v1/waivers", map[string]any{"title": "Terms", "body": "At my own risk."})["id"].(string)
	post(created, at+"/waivers/"+f.waiver+"/sign", map[string]any{"signed_name": secret + " Rivers"})
	post(created, at+"/biometrics", map[string]any{"weight_grams": 88000, "circumferences": map[string]int{"waist": 900}, "notes": secret})
	// One taken back before the erasure: erased with the rest, not counted.
	wrong := post(created, at+"/biometrics", map[string]any{"weight_grams": 880, "notes": secret})["id"].(string)
	h.must(http.StatusNoContent, http.MethodDelete, at+"/biometrics/"+wrong, s.access, nil)
	h.must(ok, http.MethodPut, at+"/goals/"+ids.New().String(), s.access, map[string]any{
		"kind": "lose_weight", "metric": "body_weight", "title": secret + " to 80 kg", "target_value": 80000, "starts_on": "2026-01-05"})
	h.must(ok, http.MethodPut, at+"/notes/"+ids.New().String(), s.access, map[string]any{"kind": "note", "body": secret + " slept badly"})
	h.must(ok, http.MethodPut, at+"/injuries/"+ids.New().String(), s.access, map[string]any{
		"body_area": "knee", "title": secret + "'s knee", "severity": 2, "status": "active"})
	post(created, at+"/photos", map[string]any{
		"id": ids.New(), "media_id": h.uploaded(s.access, "progress_photo", f.client), "pose": "front", "taken_on": "2026-06-01"})

	squat := h.must(ok, http.MethodGet, "/v1/exercises?search=squat", s.access, nil)["exercises"].([]any)[0].(map[string]any)["id"].(string)
	f.workout = post(created, "/v1/workouts", map[string]any{"client_id": f.client, "notes": secret + " was tired"})["id"].(string)
	h.must(ok, http.MethodPost, "/v1/workouts/"+f.workout+"/sets", s.access, map[string]any{
		"exercise_id": squat, "set_index": 1, "reps": 5, "load_grams": 100000, "notes": secret + " easy"})
	post(ok, "/v1/workouts/"+f.workout+"/complete", map[string]any{})
	f.shared = path(post(created, "/v1/workouts/"+f.workout+"/share", map[string]any{"message": "Well done " + secret, "include_notes": true}))

	// Money: a pack paid in part, a session taken from it, one still booked,
	// one booked with somebody else, and a draft never sent. Each money
	// request carries a key, as the app's do, so its answer is kept.
	keyed := func(path string, body any) string {
		t.Helper()
		resp, raw := h.doRaw(http.MethodPost, path, s.access, body, map[string]string{"Idempotency-Key": ids.New().String()})
		if resp.StatusCode/100 != 2 {
			t.Fatalf("%s = %d %s", path, resp.StatusCode, raw)
		}
		return raw
	}
	line := []map[string]any{{"kind": "package", "description": "10-session pack", "quantity": 1, "unit_price_minor": 50000, "package_credits": 10}}
	keyed("/v1/invoices", map[string]any{"client_id": f.client, "notes": "For " + secret, "lines": line})
	keyed("/v1/invoices", map[string]any{"client_id": f.client, "notes": "Draft for " + secret, "lines": line})
	for _, raw := range h.must(ok, http.MethodGet, "/v1/invoices", s.access, nil)["invoices"].([]any) {
		if inv := raw.(map[string]any); inv["notes"] == "For "+secret {
			f.invoice = inv["id"].(string)
		}
	}
	keyed("/v1/invoices/"+f.invoice+"/issue", map[string]any{})
	keyed("/v1/invoices/"+f.invoice+"/payments", map[string]any{
		"amount_minor": 20000, "instrument": "bank_transfer", "reference": secret + " TRF", "notes": "from " + secret})
	f.shared += " " + "/public/invoices/" + post(created, "/v1/invoices/"+f.invoice+"/share", nil)["token"].(string)

	solo := post(created, "/v1/sessions/session-types", map[string]any{"name": "PT", "duration_minutes": 60, "capacity": 1, "credit_cost": 1})["id"].(string)
	pair := post(created, "/v1/sessions/session-types", map[string]any{"name": "Pair", "duration_minutes": 60, "capacity": 2, "credit_cost": 1})["id"].(string)
	book := func(typeID string, days int, who ...string) map[string]any {
		t.Helper()
		return post(created, "/v1/sessions", map[string]any{
			"session_type_id": typeID, "starts_at": time.Now().UTC().AddDate(0, 0, days).Format(time.RFC3339), "client_ids": who,
			"notes": "Booked", "location": "Studio"})
	}
	f.sessionType = solo
	f.taken = book(solo, -2, f.client)["attendees"].([]any)[0].(map[string]any)["id"].(string)
	post(ok, "/v1/sessions/attendees/"+f.taken+"/mark", map[string]any{"status": "completed", "notes": secret + " did well"})
	book(solo, 3, f.client)
	book(pair, 5, f.client, f.other)

	// And something that reached the server through a phone's queue.
	pushed := post(ok, "/v1/sync/push", map[string]any{"operations": []map[string]any{{
		"id": ids.New(), "type": "note.save", "queued_at": "2026-06-01T09:00:00Z",
		"data": map[string]any{"id": ids.New(), "client_id": f.client, "kind": "note", "body": secret + " by phone"},
	}}})
	if pushed["applied"] != float64(1) {
		t.Fatalf("push = %v", pushed)
	}
	return f
}

func TestErasingAClientForgetsThePersonAndKeepsTheBooks(t *testing.T) {
	f := newErasable(t)
	before := journal(t, f.tenantID)
	trial := f.must(http.StatusOK, http.MethodGet, "/v1/receivables", f.access, nil)
	if where := mentions(t, secret); len(where) < 10 {
		t.Fatalf("the scenario only names the client in %v; it proves too little", where)
	}
	erase := "/v1/clients/" + f.client + "/erase"

	// The wrong name erases nobody.
	f.must(http.StatusBadRequest, http.MethodPost, erase, f.access, map[string]any{"full_name": "Leo"})
	out := f.must(http.StatusOK, http.MethodPost, erase, f.access, map[string]any{"full_name": " zebedee  RIVERS "})

	removed, kept := out["removed"].(map[string]any), out["kept"].(map[string]any)
	for what, want := range map[string]float64{
		"files": 1, "photos": 1, "measurements": 1, "workouts": 1, "goals": 1, "notes": 2, "injuries": 1,
		"health_answers": 1, "signatures": 1, "shared_pages": 1, "draft_invoices": 1, "bookings": 2,
	} {
		if removed[what] != want {
			t.Errorf("removed %s = %v, want %v", what, removed[what], want)
		}
	}
	for what, want := range map[string]float64{
		"invoices": 1, "open_invoices": 1, "payments": 1, "packages": 1, "unused_credits": 9, "sessions": 1,
	} {
		if kept[what] != want {
			t.Errorf("kept %s = %v, want %v", what, kept[what], want)
		}
	}

	if where := mentions(t, secret); len(where) != 0 {
		t.Errorf("the client is still named in %v", where)
	}
	if len(f.storage.deleted) != 1 || !strings.HasPrefix(f.storage.deleted[0], f.tenantID+"/progress_photo/") {
		t.Errorf("files removed: %v", f.storage.deleted)
	}
	for _, page := range strings.Fields(f.shared) {
		f.must(http.StatusNotFound, http.MethodGet, page, "", nil)
	}

	// Not one figure moved.
	if journal(t, f.tenantID) != before {
		t.Error("the ledger changed")
	}
	after := f.must(http.StatusOK, http.MethodGet, "/v1/receivables", f.access, nil)
	if fmt.Sprint(after["totals"]) != fmt.Sprint(trial["totals"]) || fmt.Sprint(after["total_minor"]) != fmt.Sprint(trial["total_minor"]) {
		t.Errorf("receivables were %v and are %v", trial, after)
	}
	invoice := f.must(http.StatusOK, http.MethodGet, "/v1/invoices/"+f.invoice, f.access, nil)
	if invoice["client_name"] != "Erased client" || invoice["total_minor"] != float64(50000) || invoice["paid_minor"] != float64(20000) {
		t.Errorf("the invoice = %v", invoice)
	}
	// What is owed can still be settled.
	f.must(http.StatusCreated, http.MethodPost, "/v1/invoices/"+f.invoice+"/payments", f.access,
		map[string]any{"amount_minor": 30000, "instrument": "cash"})

	// The client's own future session is off; the shared one goes ahead.
	open := 0
	for _, row := range f.rows(f.access, "sessions") {
		if row["status"] == "scheduled" && row["starts_at"].(string) > time.Now().UTC().Format(time.RFC3339) {
			open++
		}
	}
	if open != 1 {
		t.Errorf("%d future sessions stand, want the shared one", open)
	}

	// Every device is told to forget.
	i := slices.IndexFunc(f.rows(f.access, "clients"), func(r map[string]any) bool {
		return r["id"] == f.client && r["erased_at"] != nil && r["deleted_at"] != nil && r["full_name"] == "Erased client" && r["phone"] == nil
	})
	if i < 0 {
		t.Error("devices are not told the client was erased")
	}
	// The other client is untouched.
	f.must(http.StatusOK, http.MethodGet, "/v1/clients/"+f.other, f.access, nil)

	// A retry after a lost answer is the same erasure.
	again := f.must(http.StatusOK, http.MethodPost, erase, f.access, map[string]any{"full_name": secret + " Rivers"})
	if again["erased_at"] != out["erased_at"] {
		t.Errorf("erased again at %v, first at %v", again["erased_at"], out["erased_at"])
	}
}

// A phone that was offline during the erasure sends what it had queued.
func TestAnErasedClientCannotBePutBack(t *testing.T) {
	f := newErasable(t)
	f.must(http.StatusOK, http.MethodPost, "/v1/clients/"+f.client+"/erase", f.access, map[string]any{"full_name": secret + " Rivers"})

	op := func(kind string, data map[string]any) map[string]any {
		return map[string]any{"id": ids.New(), "type": kind, "queued_at": "2026-06-01T09:00:00Z", "data": data}
	}
	answers := []map[string]any{}
	for _, q := range crm.StandardParQQuestions {
		answers = append(answers, map[string]any{"question": string(q), "yes": false})
	}
	out := f.must(http.StatusOK, http.MethodPost, "/v1/sync/push", f.access, map[string]any{"operations": []map[string]any{
		op("client.create", map[string]any{"id": f.client, "full_name": secret}),
		op("client.update", map[string]any{"client_id": f.client, "phone": secret}),
		op("biometrics.record", map[string]any{"id": ids.New(), "client_id": f.client, "weight_grams": 80000, "notes": secret}),
		op("note.save", map[string]any{"id": ids.New(), "client_id": f.client, "kind": "note", "body": secret}),
		op("goal.save", map[string]any{"id": ids.New(), "client_id": f.client, "kind": "custom", "metric": "custom", "title": secret, "starts_on": "2026-06-01"}),
		op("injury.save", map[string]any{"id": ids.New(), "client_id": f.client, "body_area": "knee", "title": secret, "severity": 1}),
		op("parq.submit", map[string]any{"id": ids.New(), "client_id": f.client, "answers": answers}),
		op("workout.start", map[string]any{"id": ids.New(), "client_id": f.client, "notes": secret}),
		op("waiver.sign", map[string]any{"id": ids.New(), "client_id": f.client, "waiver_id": f.waiver, "signed_name": secret}),
		op("client.set_tags", map[string]any{"client_id": f.client, "tag_ids": []string{}}),
		op("session.book", map[string]any{"id": ids.New(), "session_type_id": f.sessionType, "client_ids": []string{f.client},
			"starts_at": time.Now().UTC().AddDate(0, 0, 9), "notes": secret}),
	}})
	if out["applied"] != float64(0) {
		t.Errorf("push = %v", out)
	}

	// The facts the books need are taken, without the words beside them.
	out = f.must(http.StatusOK, http.MethodPost, "/v1/sync/push", f.access, map[string]any{"operations": []map[string]any{
		op("payment.record", map[string]any{"id": ids.New(), "invoice_id": f.invoice, "amount_minor": 1000, "currency": "AED",
			"instrument": "cash", "reference": secret, "notes": "from " + secret}),
		op("attendance.mark", map[string]any{"attendee_id": f.taken, "status": "no_show", "notes": secret + " never came"}),
	}})
	if out["applied"] != float64(2) {
		t.Errorf("push = %v", out)
	}
	f.must(http.StatusCreated, http.MethodPost, "/v1/invoices/"+f.invoice+"/payments", f.access,
		map[string]any{"amount_minor": 1000, "instrument": "cash", "notes": secret})
	for path, body := range map[string]map[string]any{
		"/v1/media/uploads": {"kind": "progress_photo", "content_type": "image/jpeg", "byte_size": 10, "client_id": f.client},
		"/v1/invoices": {"client_id": f.client, "notes": secret, "lines": []map[string]any{
			{"kind": "service", "description": "PT", "quantity": 1, "unit_price_minor": 100}}},
		"/v1/clients/" + f.client + "/biometrics": {"weight_grams": 80000},
	} {
		if status, got := f.do(http.MethodPost, path, f.access, body); status != http.StatusNotFound {
			t.Errorf("%s = %d %v, want 404", path, status, got)
		}
	}
	if where := mentions(t, secret); len(where) != 0 {
		t.Errorf("the client came back in %v", where)
	}
}

func TestOnlyTheOwnerErasesAndOnlyTheirOwnClient(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@erase.test")
	dana := h.client(s.access, "Dana")
	other := h.signupSession("kim@elsewhere.test")
	body := map[string]any{"full_name": "Dana"}
	h.must(http.StatusNotFound, http.MethodPost, "/v1/clients/"+dana+"/erase", other.access, body)
	h.must(http.StatusForbidden, http.MethodPost, "/v1/clients/"+dana+"/erase", portalToken(t, s.tenantID, dana), body)
	trainer := h.trainerIn(s)
	h.must(http.StatusForbidden, http.MethodPost, "/v1/clients/"+dana+"/erase", trainer.access, body)
	h.must(http.StatusOK, http.MethodGet, "/v1/clients/"+dana, trainer.access, nil)
}
