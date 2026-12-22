//go:build integration

package api_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// practiceFixture is a practice in Dubai on Monday 15 June 2026, half past
// noon there, with the means to have had sessions in the past.
type practiceFixture struct {
	*harness
	session
	clock *clock.Fixed
	hour  int
}

func newPractice(t *testing.T, o harnessOptions) *practiceFixture {
	t.Helper()
	wall := &clock.Fixed{T: time.Date(2026, 6, 15, 8, 30, 0, 0, time.UTC)}
	o.clock = wall
	h := newHarnessWith(t, o)
	f := &practiceFixture{harness: h, session: h.signupSession("coach@iron.test"), clock: wall}
	return f
}

// trained puts a session on the calendar at an hour of the practice's day,
// each in a slot of its own, and marks it over HTTP.
func (f *practiceFixture) trained(client, day string, hour int, status string) string {
	f.t.Helper()
	types := f.must(http.StatusOK, http.MethodGet, "/v1/sessions/session-types", f.access, nil)["session_types"].([]any)
	var typeID string
	for _, x := range types {
		if m := x.(map[string]any); m["name"] == "1-on-1" {
			typeID = m["id"].(string)
		}
	}
	s := f.must(http.StatusCreated, http.MethodPost, "/v1/sessions", f.access, map[string]any{
		"session_type_id": typeID, "client_ids": []string{client}, "location": "Marina gym",
		"starts_at": fmt.Sprintf("%sT%02d:00:00+04:00", day, hour),
	})
	attendee := s["attendees"].([]any)[0].(map[string]any)["id"].(string)
	if status != "" {
		f.must(http.StatusOK, http.MethodPost, "/v1/sessions/attendees/"+attendee+"/mark", f.access,
			map[string]any{"status": status, "allow_overdraft": true})
	}
	return attendee
}

// sell issues a pack: price is for each of the credits.
func (f *practiceFixture) sell(client string, credits, price int, expires string) {
	f.t.Helper()
	line := map[string]any{"kind": "package", "description": "Pack", "quantity": 1, "unit_price_minor": credits * price, "package_credits": credits}
	if expires != "" {
		line["credits_expire_on"] = expires
	}
	draft := f.must(http.StatusCreated, http.MethodPost, "/v1/invoices", f.access, map[string]any{"client_id": client, "lines": []any{line}})
	f.must(http.StatusOK, http.MethodPost, "/v1/invoices/"+draft["id"].(string)+"/issue", f.access, map[string]any{"issue_date": "2026-04-01"})
}

func TestInsightsReadThePractice(t *testing.T) {
	f := newPractice(t, harnessOptions{})
	dana, leo, mia, ana := f.client(f.access, "Dana Rivers"), f.client(f.access, "Leo Ortiz"), f.client(f.access, "Mia Stone"), f.client(f.access, "Ana New")
	f.sell(dana, 20, 5000, "2026-06-25")
	f.sell(leo, 10, 4000, "")
	f.sell(mia, 10, 3000, "")

	// Dana trained four times in the four weeks to 18 May, and once since.
	for _, d := range []string{"2026-04-27", "2026-05-04", "2026-05-11", "2026-05-13", "2026-06-08"} {
		f.trained(dana, d, 7, "completed")
	}
	// Leo was last seen in April; one of his was missed and one undone.
	f.trained(leo, "2026-04-20", 7, "completed")
	f.trained(leo, "2026-04-22", 18, "no_show")
	undone := f.trained(leo, "2026-04-23", 18, "completed")
	f.must(http.StatusOK, http.MethodPost, "/v1/sessions/attendees/"+undone+"/mark", f.access, map[string]any{"status": "scheduled"})
	// Mia comes every week, and came at 1am on the first of June, which in
	// UTC is still May.
	for _, d := range []string{"2026-05-18", "2026-05-25", "2026-06-10"} {
		f.trained(mia, d, 9, "completed")
	}
	f.trained(mia, "2026-06-01", 1, "completed")

	got := f.must(http.StatusOK, http.MethodGet, "/v1/insights?months=3", f.access, nil)
	if got["from"] != "2026-04-01" || got["to"] != "2026-06-15" || got["inactive_after_days"] != 21.0 {
		t.Errorf("period = %v to %v, inactive after %v", got["from"], got["to"], got["inactive_after_days"])
	}
	risks := map[string]string{}
	for _, x := range got["at_risk"].([]any) {
		c := x.(map[string]any)
		var kinds []string
		for _, r := range c["reasons"].([]any) {
			r := r.(map[string]any)
			delete(r, "client_id")
			kinds = append(kinds, fmt.Sprint(r))
		}
		risks[c["client_name"].(string)] = strings.Join(kinds, " ")
	}
	want := map[string]string{
		"Dana Rivers": "map[kind:falling_attendance previous:4 recent:1] map[credits:15 days:10 kind:pack_expiring]",
		"Leo Ortiz":   "map[days:56 kind:inactive]",
	}
	if fmt.Sprint(risks) != fmt.Sprint(want) {
		t.Errorf("at risk = %v\nwant %v", risks, want)
	}

	months := ""
	for _, x := range got["months"].([]any) {
		m := x.(map[string]any)
		months += fmt.Sprintf("%v %v/%v/%v ", m["month"], m["clients"], m["returned"], m["previous"])
	}
	if months != "2026-04-01 2/0/0 2026-05-01 2/1/2 2026-06-01 2/2/2 " {
		t.Errorf("months = %s", months)
	}
	// May kept one of April's two. June is not over, so it is not counted.
	if r := got["retention"].(map[string]any); r["rate"] != 0.5 || r["returned"] != 1.0 || r["of"] != 2.0 {
		t.Errorf("retention = %v", r)
	}
	// 42, 0 and 23 days, and Ana has not started.
	if l := got["lifetime"].(map[string]any); l["average_days"] != 22.0 || l["clients"] != 3.0 {
		t.Errorf("lifetime = %v", l)
	}
	if a := got["attendance"].(map[string]any); a["completed"] != 10.0 || a["no_shows"] != 1.0 || a["no_show_rate"] != 1.0/11 {
		t.Errorf("attendance = %v", a)
	}
	if h := got["busiest_hours"].([]any)[0].(map[string]any); h["weekday"] != 1.0 || h["hour"] != 7.0 || h["sessions"] != 5.0 {
		t.Errorf("busiest = %v, want Mondays at seven, five times", h)
	}

	// The same total as the books, and every penny of it somebody's: the
	// no-show was billed, and the one undone came back off.
	revenue := got["revenue"].(map[string]any)
	pl := f.must(http.StatusOK, http.MethodGet, "/v1/reports/profit-and-loss?from=2026-04-01&to=2026-06-15", f.access, nil)
	if revenue["total_minor"] != pl["gross_revenue_minor"] || revenue["unattributed_minor"] != 0.0 {
		t.Errorf("revenue = %v, the books say %v", revenue, pl["gross_revenue_minor"])
	}
	earned := ""
	for _, x := range revenue["clients"].([]any) {
		c := x.(map[string]any)
		earned += fmt.Sprintf("%v %v ", c["client_name"], c["revenue_minor"])
	}
	if earned != "Dana Rivers 25000 Mia Stone 12000 Leo Ortiz 8000 " || revenue["per_client_minor"] != 15000.0 {
		t.Errorf("earned %s each %v", earned, revenue["per_client_minor"])
	}

	// Never sold a pack, never trained: nothing to say about Ana, until a
	// pack she does have runs low.
	f.sell(ana, 1, 5000, "")
	if s := fmt.Sprint(f.must(http.StatusOK, http.MethodGet, "/v1/insights", f.access, nil)["at_risk"]); !strings.Contains(s, "low_credits") {
		t.Errorf("a pack with one session left is not mentioned: %s", s)
	}
}

func TestInsightsOfAnEmptyPracticeAreEmptyNotWrong(t *testing.T) {
	f := newPractice(t, harnessOptions{})
	got := f.must(http.StatusOK, http.MethodGet, "/v1/insights", f.access, nil)
	if n := len(got["months"].([]any)); n != 6 {
		t.Errorf("%d months, want 6", n)
	}
	for part, field := range map[string]string{"retention": "rate", "lifetime": "average_days", "attendance": "no_show_rate", "revenue": "per_client_minor"} {
		if v := got[part].(map[string]any)[field]; v != nil {
			t.Errorf("%s.%s = %v, want null", part, field, v)
		}
	}
	for _, q := range []string{"0", "25", "six"} {
		f.must(http.StatusBadRequest, http.MethodGet, "/v1/insights?months="+q, f.access, nil)
	}
	f.must(http.StatusUnauthorized, http.MethodGet, "/v1/insights", "", nil)
}

func (f *practiceFixture) feed(url string, headers map[string]string) (*http.Response, string) {
	f.t.Helper()
	return f.doRaw(http.MethodGet, strings.TrimPrefix(url, "https://app.coachpulse.test"), "", nil, headers)
}

func TestCalendarFeed(t *testing.T) {
	f := newPractice(t, harnessOptions{enforcePlans: true})
	const at = "/v1/settings/calendar-feed"
	if s := f.must(http.StatusOK, http.MethodGet, at, f.access, nil); s["active"] != false {
		t.Fatalf("before = %v", s)
	}
	dana := f.client(f.access, "Dana Rivers")
	f.must(http.StatusOK, http.MethodPatch, "/v1/clients/"+dana, f.access, map[string]any{"email": "dana@example.com", "notes": "secret knee"})
	f.trained(dana, "2026-06-20", 9, "")
	f.trained(dana, "2026-04-20", 9, "") // more than thirty days ago
	f.trained(dana, "2027-02-01", 9, "") // more than 180 days off

	made := f.must(http.StatusCreated, http.MethodPost, at, f.access, map[string]any{})
	url := made["url"].(string)
	resp, body := f.feed(url, nil)
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/calendar") {
		t.Fatalf("feed = %d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	if strings.Count(body, "BEGIN:VEVENT") != 1 || !strings.Contains(body, "DTSTART:20260620T050000Z") ||
		!strings.Contains(body, "LOCATION:Marina gym") || !strings.Contains(body, "STATUS:CONFIRMED") {
		t.Errorf("feed =\n%s", body)
	}
	for _, private := range []string{"Dana", "Rivers", "dana@", "knee"} {
		if strings.Contains(body, private) {
			t.Errorf("%q is in a feed that was not to name anyone", private)
		}
	}
	if resp, _ := f.feed(url, map[string]string{"If-None-Match": resp.Header.Get("ETag")}); resp.StatusCode != http.StatusNotModified {
		t.Errorf("unchanged = %d, want 304", resp.StatusCode)
	}

	// Asking later says it is on, and never repeats the address.
	if s := f.must(http.StatusOK, http.MethodGet, at, f.access, nil); s["active"] != true || s["url"] != nil {
		t.Errorf("status = %v", s)
	}

	// A new one, with names: the old address stops working.
	named := f.must(http.StatusCreated, http.MethodPost, at, f.access, map[string]any{"include_client_names": true})["url"].(string)
	if resp, _ := f.feed(url, nil); resp.StatusCode != http.StatusNotFound {
		t.Errorf("the replaced address = %d, want 404", resp.StatusCode)
	}
	if _, body := f.feed(named, nil); !strings.Contains(body, "SUMMARY:1-on-1 - Dana\r\n") || strings.Contains(body, "Rivers") {
		t.Errorf("want the first name alone:\n%s", body)
	}

	// Someone who cancelled their place is not who is coming.
	place := f.trained(dana, "2026-06-22", 9, "early_cancel")
	if _, body := f.feed(named, nil); strings.Count(body, "- Dana") != 1 || strings.Count(body, "BEGIN:VEVENT") != 2 {
		t.Errorf("a cancelled place (%s) is still named:\n%s", place, body)
	}

	// Cancelling is said, not hidden: a calendar that simply lost the event
	// may keep showing its copy.
	sessions := f.must(http.StatusOK, http.MethodGet, "/v1/sessions?from=2026-06-19T00:00:00Z&to=2026-06-21T00:00:00Z", f.access, nil)["sessions"].([]any)
	if status, b := f.do(http.MethodDelete, "/v1/sessions/"+sessions[0].(map[string]any)["id"].(string), f.access, nil); status >= 300 {
		t.Fatalf("cancel = %d %v", status, b)
	}
	if _, body := f.feed(named, nil); !strings.Contains(body, "STATUS:CANCELLED") {
		t.Errorf("a cancelled session:\n%s", body)
	}

	// Another practice reads its own.
	other := f.signup("other@gym.test")
	if s := f.must(http.StatusOK, http.MethodGet, at, other, nil); s["active"] != false {
		t.Errorf("another practice sees %v", s)
	}
	theirs := f.must(http.StatusCreated, http.MethodPost, at, other, map[string]any{})["url"].(string)
	if _, body := f.feed(theirs, nil); strings.Contains(body, "VEVENT") {
		t.Error("another practice's feed has this one's sessions")
	}

	// Only the hash is kept; and it can be turned off after the plan lapses.
	token := strings.TrimSuffix(named[strings.LastIndex(named, "/")+1:], ".ics")
	if found := mentions(t, token); len(found) > 0 {
		t.Errorf("the address is stored in %v", found)
	}
	f.clock.T = f.clock.T.AddDate(1, 0, 0)
	access := f.must(http.StatusOK, http.MethodPost, "/v1/auth/login", "", map[string]any{
		"email": "coach@iron.test", "password": password})["tokens"].(map[string]any)["access_token"].(string)
	f.must(http.StatusOK, http.MethodDelete, at, access, nil)
	if resp, _ := f.feed(named, nil); resp.StatusCode != http.StatusNotFound {
		t.Errorf("turned off = %d, want 404", resp.StatusCode)
	}
}

func TestARepeatingInvoiceOverHTTPAndSync(t *testing.T) {
	f := newPractice(t, harnessOptions{})
	dana := f.client(f.access, "Dana Rivers")
	id := ids.New().String()
	body := map[string]any{
		"id": id, "client_id": dana, "cadence": "monthly", "every": 1, "starts_on": "2026-07-01", "auto_issue": false,
		"lines": []any{map[string]any{"kind": "service", "description": "Online coaching", "quantity": 1, "unit_price_minor": 9000}},
	}
	push := func(typ string, data any) string {
		t.Helper()
		out := f.must(http.StatusOK, http.MethodPost, "/v1/sync/push", f.access, map[string]any{
			"operations": []any{map[string]any{"id": ids.New().String(), "type": typ, "data": data, "queued_at": f.clock.T}}})
		return out["results"].([]any)[0].(map[string]any)["status"].(string)
	}
	if s := push("recurring_invoice.save", body); s != "applied" {
		t.Fatalf("save = %s", s)
	}
	at := "/v1/recurring-invoices/" + id
	if r := f.must(http.StatusOK, http.MethodGet, at, f.access, nil); r["next_run_on"] != "2026-07-01" || r["total_minor"] != 9000.0 {
		t.Errorf("saved as %v", r)
	}
	body["every"] = 2
	f.must(http.StatusOK, http.MethodPut, at, f.access, body)
	if s := push("recurring_invoice.pause", map[string]any{"id": id, "paused": true}); s != "applied" {
		t.Errorf("pause = %s", s)
	}
	if s := fmt.Sprint(f.rows(f.access, "recurring_invoices")); !strings.Contains(s, "Online coaching") || strings.Contains(s, "paused_at:<nil>") {
		t.Errorf("a device is told %s", s)
	}
	if r := f.must(http.StatusOK, http.MethodPost, at+"/resume", f.access, nil); r["paused_at"] != nil {
		t.Errorf("resumed as %v", r)
	}
	other := f.signup("other@gym.test")
	f.must(http.StatusNotFound, http.MethodGet, at, other, nil)
	f.must(http.StatusNotFound, http.MethodPut, at, other, body)
	// Nor can another practice arrange one for a client who is not theirs: the
	// foreign key alone would let it.
	theirs := map[string]any{"client_id": dana, "cadence": "monthly", "starts_on": "2026-07-01", "lines": body["lines"]}
	f.must(http.StatusNotFound, http.MethodPost, "/v1/recurring-invoices", other, theirs)
	// It is priced in the practice's currency, which cannot move under it.
	if status, b := f.do(http.MethodPatch, "/v1/settings", f.access, map[string]any{"currency": "KWD"}); status != http.StatusConflict {
		t.Errorf("changing the currency = %d %v", status, b)
	}
	if s := push("recurring_invoice.delete", map[string]any{"id": id}); s != "applied" {
		t.Errorf("delete = %s", s)
	}
	if l := f.must(http.StatusOK, http.MethodGet, "/v1/recurring-invoices", f.access, nil); len(l["recurring_invoices"].([]any)) != 0 {
		t.Errorf("after deleting: %v", l)
	}
}

func TestPagesAreInTheClientsLanguage(t *testing.T) {
	f := newPractice(t, harnessOptions{})
	dana := f.client(f.access, "Dana Rivers")
	if _, err := testsupport.OpenOwner(t).Raw().Exec(context.Background(),
		`UPDATE tenants SET vat_registered = true, trn = '100123456700003', vat_rate_bp = 500, prices_include_vat = true`); err != nil {
		t.Fatal(err)
	}
	draft := f.must(http.StatusCreated, http.MethodPost, "/v1/invoices", f.access, map[string]any{
		"client_id": dana, "lines": []any{map[string]any{"kind": "service", "description": "Online coaching", "quantity": 1, "unit_price_minor": 10500}}})
	inv := "/v1/invoices/" + draft["id"].(string)
	issued := f.must(http.StatusOK, http.MethodPost, inv+"/issue", f.access, map[string]any{"issue_date": "2026-06-15"})
	if issued["net_minor"] != 10000.0 || issued["vat_minor"] != 500.0 || issued["total_minor"] != 10500.0 {
		t.Errorf("issued = %v", issued)
	}
	link := f.must(http.StatusCreated, http.MethodPost, inv+"/share", f.access, nil)["url"].(string)
	page := func(want ...string) {
		t.Helper()
		_, body := f.feed(link, map[string]string{"Accept": "text/html"})
		for _, w := range want {
			if !strings.Contains(body, w) {
				t.Errorf("missing %q in\n%s", w, body)
			}
		}
	}
	page(`lang="en"`, "VAT", "100.00", "5.00", "105.00", "100123456700003")
	setLanguage := func(v any) {
		t.Helper()
		f.must(http.StatusOK, http.MethodPatch, "/v1/clients/"+dana, f.access, map[string]any{"language": v})
	}
	// Chosen after the link was sent: the same link follows.
	setLanguage("ar")
	page(`lang="ar"`, `dir="rtl"`, "ضريبة القيمة المضافة", "100123456700003")
	// The practice's language, until the client has one of their own.
	setLanguage(nil)
	f.must(http.StatusOK, http.MethodPatch, "/v1/settings", f.access, map[string]any{"language": "ar"})
	page(`dir="rtl"`)
	setLanguage("en")
	page(`lang="en"`)
	f.must(http.StatusBadRequest, http.MethodPatch, "/v1/clients/"+dana, f.access, map[string]any{"language": "fr"})

	// A dead link has no client to ask, so it answers the browser.
	resp, body := f.feed("/public/invoices/nothing", map[string]string{"Accept": "text/html", "Accept-Language": "ar-AE,en;q=0.5"})
	if resp.StatusCode != http.StatusNotFound || !strings.Contains(body, `dir="rtl"`) {
		t.Errorf("a dead link = %d\n%s", resp.StatusCode, body)
	}

	_, csv := f.doRaw(http.MethodGet, "/v1/exports/invoices.csv?from=2026-06-01&to=2026-06-30", f.access, nil, nil)
	if !strings.Contains(csv, "vat") || !strings.Contains(csv, "5.00") || !strings.Contains(csv, "100123456700003") {
		t.Errorf("invoices.csv = %s", csv)
	}
}

// Erasing a client takes their arrangement with it: it must not go on billing
// someone the practice was told to forget.
func TestErasingAClientEndsTheirRepeatingInvoice(t *testing.T) {
	f := newErasable(t)
	f.must(http.StatusCreated, http.MethodPost, "/v1/recurring-invoices", f.access, map[string]any{
		"client_id": f.client, "cadence": "monthly", "starts_on": "2099-01-01",
		"lines": []any{map[string]any{"kind": "service", "description": secret + " plan", "quantity": 1, "unit_price_minor": 9000}}})
	f.must(http.StatusOK, http.MethodPost, "/v1/clients/"+f.client+"/erase", f.access, map[string]any{"full_name": secret + " Rivers"})
	var n int
	if err := testsupport.OpenOwner(t).Raw().QueryRow(context.Background(), `SELECT count(*) FROM recurring_invoices`).Scan(&n); err != nil || n != 0 {
		t.Errorf("%d left, %v", n, err)
	}
}

// A screen that knows only how long is too long must not switch the
// follow-ups off by saving it, and the phone is told what was chosen.
func TestChoosingWhenAClientIsInactiveLeavesTheOtherAutomationsAlone(t *testing.T) {
	f := newPractice(t, harnessOptions{})
	f.must(http.StatusOK, http.MethodPatch, "/v1/settings", f.access,
		map[string]any{"automations": map[string]any{"renewal_due": true, "overdue_invoice": true}})
	got := f.must(http.StatusOK, http.MethodPatch, "/v1/settings", f.access,
		map[string]any{"automations": map[string]any{"inactive_after_days": 10}})["automations"].(map[string]any)
	if got["renewal_due"] != true || got["overdue_invoice"] != true || got["inactive_after_days"] != 10.0 {
		t.Errorf("automations = %v", got)
	}
	if days := f.must(http.StatusOK, http.MethodGet, "/v1/insights", f.access, nil)["inactive_after_days"]; days != 10.0 {
		t.Errorf("insights count inactive after %v days", days)
	}
	status, _ := f.do(http.MethodPatch, "/v1/settings", f.access, map[string]any{"automations": map[string]any{"inactive_after_days": 366}})
	if status != http.StatusBadRequest {
		t.Errorf("366 days answered %d", status)
	}
}
