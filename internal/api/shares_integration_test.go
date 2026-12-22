//go:build integration

package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// shareScenario is internal/shares/testdata/scenario.json: one client's
// history and what their shared pages must say. The app's tests read the same
// file (app/src/__tests__/shares.test.ts).
type shareScenario struct {
	Now      time.Time
	Month    string
	Client   string
	Message  string
	Sessions []struct {
		At     time.Time
		Status string
	}
	Workouts []struct {
		On     string
		Status string
		Shared bool
		Notes  map[string]string
		Sets   []struct {
			Exercise string
			Reps     *int
			Load     *int
			Warmup   bool
			Done     *bool
			Note     string
		}
	}
	Measurements []struct {
		On     string
		Weight *int
		Fat    *int
		Sites  map[string]int
	}
	Goals []struct {
		Title, Kind, Metric, Direction, Unit, Starts, Status string
		Exercise, Site, Due                                  *string
		Distance, Baseline, Target, Current                  *int
		CurrentOn                                            *string `json:"current_on"`
		AchievedAt                                           *string `json:"achieved_at"`
	}
	Report                   map[string]any
	Recap                    map[string]any
	GoalsWithoutMeasurements []string `json:"goals_without_measurements"`
}

func loadShareScenario(t *testing.T) shareScenario {
	t.Helper()
	raw, err := os.ReadFile("../shares/testdata/scenario.json")
	if err != nil {
		t.Fatal(err)
	}
	var s shareScenario
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

type shareFixture struct {
	*harness
	scenario                      shareScenario
	clock                         *clock.Fixed
	access, tenant, client, shown string
}

// newShareFixture signs up a trainer whose client has the scenario's history.
func newShareFixture(t *testing.T, enforcePlans bool) *shareFixture {
	s := loadShareScenario(t)
	wall := &clock.Fixed{T: s.Now}
	h := newHarnessWith(t, harnessOptions{clock: wall, enforcePlans: enforcePlans})
	session := h.signupSession("coach@iron.test")
	f := &shareFixture{harness: h, scenario: s, clock: wall, access: session.access, tenant: session.tenantID}
	_, created := h.do(http.MethodPost, "/v1/clients", f.access, map[string]any{
		"full_name": s.Client, "email": "private@example.com", "phone": "+97333000000",
		"medical_notes": "asthma inhaler",
	})
	f.client = created["id"].(string)

	f.tx(func(ctx context.Context, tx pgx.Tx) error {
		exec := func(q string, args ...any) {
			t.Helper()
			if _, err := tx.Exec(ctx, q, args...); err != nil {
				t.Fatalf("%v\n%s", err, q)
			}
		}
		for _, x := range s.Sessions {
			id := ids.New()
			exec(`INSERT INTO sessions (id, tenant_id, session_type_id, starts_at, ends_at, blocked_range)
			      VALUES ($1, $2, (SELECT id FROM session_types ORDER BY name LIMIT 1), $3::timestamptz, $3::timestamptz + interval '1 hour',
			              tstzrange($3::timestamptz, $3::timestamptz + interval '1 hour'))`, id, f.tenant, x.At)
			exec(`INSERT INTO session_attendees (id, tenant_id, session_id, client_id, status) VALUES ($1, $2, $3, $4, $5)`,
				ids.New(), f.tenant, id, f.client, x.Status)
		}
		for _, w := range s.Workouts {
			id := ids.New()
			if w.Shared {
				f.shown = id.String()
			}
			exec(`INSERT INTO workout_sessions (id, tenant_id, client_id, performed_on, status) VALUES ($1, $2, $3, $4::date, $5)`,
				id, f.tenant, f.client, w.On, w.Status)
			for i, set := range w.Sets {
				exec(`INSERT INTO set_logs (id, tenant_id, workout_session_id, exercise_id, set_index, reps, load_grams, is_warmup, completed, notes)
				      VALUES ($1, $2, $3, (SELECT id FROM exercises WHERE name = $4), $5, $6, $7, $8, $9, $10)`,
					ids.New(), f.tenant, id, set.Exercise, i+1, set.Reps, set.Load, set.Warmup, set.Done == nil || *set.Done, set.Note)
			}
			for exercise, note := range w.Notes {
				exec(`INSERT INTO workout_exercises (id, tenant_id, workout_session_id, slot_id, exercise_id, notes)
				      SELECT $1, $2, $3, id, id, $5 FROM exercises WHERE name = $4`, ids.New(), f.tenant, id, exercise, note)
			}
		}
		for _, m := range s.Measurements {
			if m.Sites == nil {
				m.Sites = map[string]int{}
			}
			exec(`INSERT INTO biometric_entries (id, tenant_id, client_id, measured_on, weight_grams, body_fat_bp, circumferences)
			      VALUES ($1, $2, $3, $4::date, $5, $6, $7)`, ids.New(), f.tenant, f.client, m.On, m.Weight, m.Fat, m.Sites)
		}
		for _, g := range s.Goals {
			status := g.Status
			if status == "" {
				status = "active"
			}
			exec(`INSERT INTO client_goals (id, tenant_id, client_id, kind, metric, direction, title, exercise_id, site, distance_metres,
			        custom_unit, baseline_value, target_value, current_value, current_on, starts_on, target_date, status, achieved_at)
			      VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT id FROM exercises WHERE name = $8), $9, $10, $11, $12, $13, $14, $15::date, $16::date, $17::date, $18, $19::timestamptz)`,
				ids.New(), f.tenant, f.client, g.Kind, g.Metric, g.Direction, g.Title, g.Exercise, g.Site, g.Distance,
				g.Unit, g.Baseline, g.Target, g.Current, g.CurrentOn, g.Starts, g.Due, status, g.AchievedAt)
		}
		return nil
	})
	return f
}

func (f *shareFixture) tx(fn func(ctx context.Context, tx pgx.Tx) error) {
	f.t.Helper()
	tenant, err := ids.Parse(f.tenant)
	if err != nil {
		f.t.Fatal(err)
	}
	ctx := context.Background()
	if err := testsupport.OpenApp(f.t).InTenantTx(ctx, tenant, func(tx pgx.Tx) error { return fn(ctx, tx) }); err != nil {
		f.t.Fatal(err)
	}
}

func (f *shareFixture) shareRecap(body map[string]any) (int, map[string]any) {
	return f.do(http.MethodPost, "/v1/workouts/"+f.shown+"/share", f.access, body)
}

func (f *shareFixture) shareReport(body map[string]any) (int, map[string]any) {
	return f.do(http.MethodPost, "/v1/clients/"+f.client+"/progress-report/share", f.access, body)
}

func (f *shareFixture) links() []any {
	f.t.Helper()
	status, body := f.do(http.MethodGet, "/v1/clients/"+f.client+"/share-links", f.access, nil)
	if status != http.StatusOK {
		f.t.Fatalf("list = %d %v", status, body)
	}
	return body["share_links"].([]any)
}

func sameJSON(t *testing.T, what string, got, want map[string]any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		g, _ := json.MarshalIndent(got, "", " ")
		w, _ := json.MarshalIndent(want, "", " ")
		t.Errorf("%s =\n%s\nwant\n%s", what, g, w)
	}
}

func path(link map[string]any) string {
	return strings.TrimPrefix(link["url"].(string), "https://app.coachpulse.test")
}

func TestAProgressReportOverHTTP(t *testing.T) {
	f := newShareFixture(t, false)
	status, link := f.shareReport(map[string]any{"month": f.scenario.Month, "message": f.scenario.Message, "units": "kg"})
	if status != http.StatusCreated || link["kind"] != "progress_report" || link["day"] != "2026-11-01" {
		t.Fatalf("share = %d %v", status, link)
	}
	if !strings.HasPrefix(path(link), "/public/reports/") {
		t.Errorf("url = %v", link["url"])
	}

	_, report := f.do(http.MethodGet, path(link), "", nil)
	sameJSON(t, "report", report, f.scenario.Report)

	resp, html := f.doRaw(http.MethodGet, path(link), "", nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(html, "November 2026") || !strings.Contains(html, "Squat 125 kg") {
		t.Fatalf("page = %d %s", resp.StatusCode, html)
	}
	for header, want := range map[string]string{
		"Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "Content-Type": "text/html",
	} {
		if got := resp.Header.Get(header); !strings.Contains(got, want) {
			t.Errorf("%s = %q, want %s", header, got, want)
		}
	}
	// Nothing beyond the report: no surname, contact, medical note or id.
	for _, secret := range []string{"Khalid", "private@example.com", "97333000000", "asthma", f.client, f.tenant} {
		if strings.Contains(html, secret) || strings.Contains(fmt.Sprint(report), secret) {
			t.Errorf("the page gives away %q", secret)
		}
	}

	// Without the body: neither the measurements nor the goals that repeat them.
	_, link = f.shareReport(map[string]any{"month": "2026-11-20", "include_measurements": false})
	_, report = f.do(http.MethodGet, path(link), "", nil)
	if m := report["measurements"].([]any); len(m) != 0 {
		t.Errorf("measurements = %v, want none", m)
	}
	var titles []string
	for _, g := range report["goals"].([]any) {
		titles = append(titles, g.(map[string]any)["title"].(string))
	}
	if !reflect.DeepEqual(titles, f.scenario.GoalsWithoutMeasurements) {
		t.Errorf("goals without the body = %v", titles)
	}
}

func TestAWorkoutRecapOverHTTP(t *testing.T) {
	f := newShareFixture(t, false)
	ask := map[string]any{"message": f.scenario.Message, "include_notes": true, "duration_minutes": 52, "units": "kg"}
	status, link := f.shareRecap(ask)
	if status != http.StatusCreated || link["workout_id"] != f.shown || link["day"] != "2026-11-19" {
		t.Fatalf("share = %d %v", status, link)
	}
	_, recap := f.do(http.MethodGet, path(link), "", nil)
	sameJSON(t, "recap", recap, f.scenario.Recap)

	// The page is what was sent: a note typed afterwards does not appear.
	f.tx(func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE workout_exercises SET notes = 'Fakes his depth' WHERE workout_session_id = $1`, f.shown)
		return err
	})
	if _, html := f.doRaw(http.MethodGet, path(link), "", nil, nil); strings.Contains(html, "Fakes") || !strings.Contains(html, "Brace earlier") {
		t.Error("the recap changed after it was sent")
	}

	// Notes are the trainer's unless they say otherwise.
	_, second := f.shareRecap(map[string]any{})
	_, html := f.doRaw(http.MethodGet, path(second), "", nil, nil)
	if strings.Contains(html, "Fakes") || strings.Contains(html, "Slowed") {
		t.Error("notes were shared without being asked for")
	}
	// Sending again replaced the first link, and there is only ever one.
	if status, _ := f.do(http.MethodGet, path(link), "", nil); status != http.StatusNotFound {
		t.Errorf("the replaced link = %d, want 404", status)
	}
	if links := f.links(); len(links) != 1 {
		t.Errorf("links = %v, want one", links)
	}
}

func TestASharedPageCloses(t *testing.T) {
	f := newShareFixture(t, false)
	month := map[string]any{"month": f.scenario.Month}
	_, recap := f.shareRecap(map[string]any{})
	_, report := f.shareReport(month)
	gone := func(why, p string) {
		t.Helper()
		if status, _ := f.do(http.MethodGet, p, "", nil); status != http.StatusNotFound {
			t.Errorf("%s: %d, want 404", why, status)
		}
	}

	// A token opens its own kind of page only, and a made-up one nothing.
	gone("a recap's token as a report", strings.Replace(path(recap), "workouts", "reports", 1))
	gone("a recap's token as an invoice", strings.Replace(path(recap), "workouts", "invoices", 1))
	gone("a forged token", "/public/reports/"+strings.Repeat("A", 43))

	links := f.links()
	if len(links) != 2 {
		t.Fatalf("links = %v", links)
	}
	for _, l := range links {
		for _, secret := range []string{"url", "token", "token_hash", "payload"} {
			if _, there := l.(map[string]any)[secret]; there {
				t.Errorf("the list carries %q", secret)
			}
		}
	}

	// Another practice can neither see nor close them.
	other := f.signup("other@gym.test")
	if status, _ := f.do(http.MethodGet, "/v1/clients/"+f.client+"/share-links", other, nil); status != http.StatusNotFound {
		t.Errorf("another practice listed the links: %d", status)
	}
	closeReport := "/v1/share-links/" + report["id"].(string)
	if status, _ := f.do(http.MethodDelete, closeReport, other, nil); status != http.StatusNotFound {
		t.Errorf("another practice revoked a link: %d", status)
	}
	if status, _ := f.do(http.MethodPost, "/v1/workouts/"+f.shown+"/share", other, map[string]any{}); status != http.StatusNotFound {
		t.Errorf("another practice shared the workout: %d", status)
	}

	// Revoked: closed, off the list, and nothing kept behind it.
	if status, _ := f.do(http.MethodDelete, closeReport, f.access, nil); status != http.StatusNoContent {
		t.Fatalf("revoke = %d", status)
	}
	gone("a revoked link", path(report))
	if status, _ := f.do(http.MethodDelete, closeReport, f.access, nil); status != http.StatusNotFound {
		t.Errorf("revoking twice = %d, want 404", status)
	}
	f.tx(func(ctx context.Context, tx pgx.Tx) error {
		var payload string
		err := tx.QueryRow(ctx, `SELECT payload::text FROM share_links WHERE id = $1`, report["id"]).Scan(&payload)
		if payload != "{}" {
			t.Errorf("a revoked link still holds %s", payload)
		}
		return err
	})
	// A person who taps a closed link reads a sentence, not an error object.
	resp, html := f.doRaw(http.MethodGet, path(report), "", nil, nil)
	if resp.StatusCode != http.StatusNotFound || !strings.Contains(html, "This link has closed") {
		t.Errorf("closed page = %d %s", resp.StatusCode, html)
	}

	// Deleting the workout closes its recap; expiry closes a report.
	f.tx(func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE workout_sessions SET deleted_at = now() WHERE id = $1`, f.shown)
		return err
	})
	gone("a deleted workout's recap", path(recap))

	_, report = f.shareReport(month)
	f.clock.Advance(364 * 24 * time.Hour)
	if status, _ := f.do(http.MethodGet, path(report), "", nil); status != http.StatusOK {
		t.Errorf("a report within its year = %d", status)
	}
	f.clock.Advance(2 * 24 * time.Hour)
	gone("an expired link", path(report))
}

func TestDeletingAClientClosesTheirLinks(t *testing.T) {
	f := newShareFixture(t, false)
	_, report := f.shareReport(map[string]any{"month": f.scenario.Month})
	if status, body := f.do(http.MethodDelete, "/v1/clients/"+f.client, f.access, nil); status != http.StatusNoContent {
		t.Fatalf("delete client = %d %v", status, body)
	}
	if status, _ := f.do(http.MethodGet, path(report), "", nil); status != http.StatusNotFound {
		t.Errorf("a deleted client's report still opens: %d", status)
	}
}

func TestWhatCannotBeShared(t *testing.T) {
	f := newShareFixture(t, false)
	for name, c := range map[string]struct {
		body map[string]any
		want int
	}{
		"no month":         {map[string]any{}, http.StatusBadRequest},
		"a future month":   {map[string]any{"month": "2027-01-01"}, http.StatusBadRequest},
		"an empty month":   {map[string]any{"month": "2026-03-01"}, http.StatusBadRequest},
		"unknown units":    {map[string]any{"month": "2026-11-01", "units": "stone"}, http.StatusBadRequest},
		"too long a word":  {map[string]any{"month": "2026-11-01", "message": strings.Repeat("a", 2001)}, http.StatusBadRequest},
		"the month so far": {map[string]any{"month": "2026-12-01"}, http.StatusCreated},
	} {
		if status, body := f.shareReport(c.body); status != c.want {
			t.Errorf("%s = %d %v, want %d", name, status, body, c.want)
		}
	}
	if status, _ := f.shareRecap(map[string]any{"duration_minutes": 0}); status != http.StatusBadRequest {
		t.Errorf("a zero-minute workout = %d", status)
	}

	// A month still running stops at today and says so.
	_, link := f.shareReport(map[string]any{"month": "2026-12-01"})
	_, report := f.do(http.MethodGet, path(link), "", nil)
	if report["to"] != "2026-12-10" || report["complete"] != false {
		t.Errorf("the month so far = %v to %v", report["complete"], report["to"])
	}

	// An unfinished workout has no recap yet.
	f.tx(func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE workout_sessions SET status = 'in_progress' WHERE id = $1`, f.shown)
		return err
	})
	if status, _ := f.shareRecap(map[string]any{}); status != http.StatusConflict {
		t.Errorf("an unfinished workout = %d, want 409", status)
	}
}

// Two devices sharing at once leave one link that works, not an error.
func TestSharingTwiceAtOnceLeavesOneLink(t *testing.T) {
	f := newShareFixture(t, false)
	results := make(chan int, 6)
	for range cap(results) {
		go func() {
			req, _ := http.NewRequest(http.MethodPost, f.server.URL+"/v1/workouts/"+f.shown+"/share", strings.NewReader(`{}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+f.access)
			resp, err := f.server.Client().Do(req)
			if err != nil {
				results <- 0
				return
			}
			_ = resp.Body.Close()
			results <- resp.StatusCode
		}()
	}
	for range cap(results) {
		if status := <-results; status != http.StatusCreated {
			t.Errorf("share = %d, want 201", status)
		}
	}
	if links := f.links(); len(links) != 1 {
		t.Errorf("%d links open, want one", len(links))
	}
}

// A trainer whose plan has lapsed cannot send new pages, and can still take
// back the ones they sent.
func TestALapsedPlanCanStillRevoke(t *testing.T) {
	f := newShareFixture(t, true)
	_, link := f.shareReport(map[string]any{"month": f.scenario.Month})
	f.clock.Advance(60 * 24 * time.Hour)
	status, login := f.do(http.MethodPost, "/v1/auth/login", "", map[string]any{
		"email": "coach@iron.test", "password": "correct-horse-battery-staple",
	})
	if status != http.StatusOK {
		t.Fatalf("login = %d %v", status, login)
	}
	f.access = login["tokens"].(map[string]any)["access_token"].(string)
	if status, body := f.shareReport(map[string]any{"month": f.scenario.Month}); status < 400 || errorCode(body) != "subscription_inactive" {
		t.Fatalf("sharing on a lapsed plan = %d %v", status, body)
	}
	if status, _ := f.do(http.MethodDelete, "/v1/share-links/"+link["id"].(string), f.access, nil); status != http.StatusNoContent {
		t.Errorf("revoking on a lapsed plan = %d, want 204", status)
	}
}
