//go:build integration

package api_test

import (
	"context"
	"encoding/csv"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/media"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/testsupport"
)

// oneAMInDubai is 01:00 on 1 June in Dubai and still 31 May in UTC: the hour
// in which a report that reads the server's clock shows the wrong month.
var oneAMInDubai = time.Date(2026, 5, 31, 21, 0, 0, 0, time.UTC)

// books is a practice with a small, known history, in AED:
//
//	10 April  a ten-pack issued at 500.00, due 20 April
//	12 April  200.00 of it paid in cash
//	 3 May    50.00 recorded by mistake, then reversed
//	 5 May    300.00 of rent by bank transfer
//	 6 May    10.00 of travel, voided
//	10 May    one session delivered, earning 50.00
type books struct {
	*harness
	token     string
	clientID  string
	invoiceID string
	rentID    string
}

func (h *harness) must(want int, method, path, token string, body any) map[string]any {
	h.t.Helper()
	status, out := h.do(method, path, token, body)
	if status != want {
		h.t.Fatalf("%s %s = %d %v, want %d", method, path, status, out, want)
	}
	return out
}

func newBooks(t *testing.T) books {
	t.Helper()
	h := newHarnessWith(t, harnessOptions{clock: clock.Fixed{T: oneAMInDubai}})
	b := books{harness: h, token: h.signupSession("owner@books.test").access}

	client := h.must(http.StatusCreated, http.MethodPost, "/v1/clients", b.token, map[string]any{"full_name": "=Dana, Rivers"})
	b.clientID = client["id"].(string)
	draft := h.must(http.StatusCreated, http.MethodPost, "/v1/invoices", b.token, map[string]any{
		"client_id": b.clientID, "due_date": "2026-04-20",
		"lines": []map[string]any{{"kind": "package", "description": "10-session pack",
			"quantity": 1, "unit_price_minor": 50000, "package_credits": 10}},
	})
	b.invoiceID = draft["id"].(string)
	h.must(http.StatusOK, http.MethodPost, "/v1/invoices/"+b.invoiceID+"/issue", b.token, map[string]any{"issue_date": "2026-04-10"})
	pay := "/v1/invoices/" + b.invoiceID + "/payments"
	h.must(http.StatusCreated, http.MethodPost, pay, b.token, map[string]any{
		"amount_minor": 20000, "instrument": "cash", "received_on": "2026-04-12", "reference": "+971 50 1"})
	mistake := h.must(http.StatusCreated, http.MethodPost, pay, b.token, map[string]any{
		"amount_minor": 5000, "instrument": "cheque", "received_on": "2026-05-03"})
	paymentID := mistake["payment"].(map[string]any)["id"].(string)
	h.must(http.StatusOK, http.MethodPost, pay+"/"+paymentID+"/reverse", b.token, map[string]any{"reason": "not theirs"})

	rent := h.must(http.StatusCreated, http.MethodPost, "/v1/expenses", b.token, map[string]any{
		"spent_on": "2026-05-05", "amount_minor": 30000, "category": "expense_floor_rent",
		"instrument": "bank_transfer", "vendor": "Iron House"})
	b.rentID = rent["id"].(string)
	travel := h.must(http.StatusCreated, http.MethodPost, "/v1/expenses", b.token, map[string]any{
		"spent_on": "2026-05-06", "amount_minor": 1000, "category": "expense_travel_mileage", "instrument": "cash"})
	h.must(http.StatusOK, http.MethodPost, "/v1/expenses/"+travel["id"].(string)+"/void", b.token, map[string]any{"reason": "personal"})

	types := h.must(http.StatusOK, http.MethodGet, "/v1/sessions/session-types", b.token, nil)["session_types"].([]any)
	var typeID string
	for _, raw := range types {
		if row := raw.(map[string]any); row["name"] == "1-on-1" {
			typeID = row["id"].(string)
		}
	}
	session := h.must(http.StatusCreated, http.MethodPost, "/v1/sessions", b.token, map[string]any{
		"session_type_id": typeID, "starts_at": "2026-05-10T09:00:00+04:00", "client_ids": []string{b.clientID}})
	attendee := session["attendees"].([]any)[0].(map[string]any)["id"].(string)
	h.must(http.StatusOK, http.MethodPost, "/v1/sessions/attendees/"+attendee+"/mark", b.token, map[string]any{"status": "completed"})
	return b
}

func (b books) report(path string) map[string]any {
	b.t.Helper()
	return b.must(http.StatusOK, http.MethodGet, "/v1/reports/"+path, b.token, nil)
}

func minor(t *testing.T, what string, row map[string]any, want map[string]float64) {
	t.Helper()
	for k, v := range want {
		if row[k] != v {
			t.Errorf("%s: %s = %v, want %v", what, k, row[k], v)
		}
	}
}

func TestReportsReadTheBooks(t *testing.T) {
	b := newBooks(t)

	pl := b.report("profit-and-loss?from=2026-05-01&to=2026-05-31")
	minor(t, "May", pl, map[string]float64{
		"gross_revenue_minor": 5000, "operating_expenses_minor": 30000, "net_profit_minor": -25000})
	if got := pl["expenses"].([]any); len(got) != 1 || got[0].(map[string]any)["slug"] != "expense_floor_rent" {
		t.Errorf("the voided expense is still a line of the report: %v", got)
	}
	if pl["from"] != "2026-05-01" || pl["to"] != "2026-05-31" {
		t.Errorf("period = %v to %v", pl["from"], pl["to"])
	}

	// With no dates, it is the practice's month to date: June, though the
	// server's clock says May.
	if june := b.report("profit-and-loss"); june["from"] != "2026-06-01" || june["to"] != "2026-06-01" {
		t.Errorf("default period = %v to %v, want 1 June", june["from"], june["to"])
	}

	overview := b.report("overview?months=3")["months"].([]any)
	if len(overview) != 3 {
		t.Fatalf("overview has %d months, want 3", len(overview))
	}
	for i, want := range []map[string]float64{
		{"earned_minor": 0, "expenses_minor": 0, "collected_minor": 20000, "outstanding_minor": 30000, "unearned_minor": 50000},
		{"earned_minor": 5000, "expenses_minor": 30000, "collected_minor": 0, "outstanding_minor": 30000, "unearned_minor": 45000},
		{"earned_minor": 0, "expenses_minor": 0, "collected_minor": 0, "outstanding_minor": 30000, "unearned_minor": 45000},
	} {
		row := overview[i].(map[string]any)
		minor(t, "overview "+row["month"].(string), row, want)
	}
	if got := overview[2].(map[string]any)["month"]; got != "2026-06-01" {
		t.Errorf("the last month is %v, want June", got)
	}
	if got := len(b.report("overview")["months"].([]any)); got != 6 {
		t.Errorf("the overview defaults to %d months, want 6", got)
	}

	cash := b.report("cash?from=2026-04-01&to=2026-05-31")
	minor(t, "cash", cash, map[string]float64{"total_minor": 20000})
	if by := cash["by_instrument"].([]any); len(by) != 1 || by[0].(map[string]any)["instrument"] != "cash" {
		t.Errorf("a reversed cheque still counts as collected: %v", by)
	}
	if months := cash["months"].([]any); len(months) != 2 {
		t.Errorf("cash lists %d months, want 2 (an empty one is a zero, not a gap)", len(months))
	}

	tb := b.report("trial-balance?as_of=2026-05-31")
	if tb["balanced"] != true || tb["total_debits_minor"] != tb["total_credits_minor"] {
		t.Errorf("trial balance does not balance: %v", tb)
	}

	owed := b.report("receivables")
	minor(t, "receivables", owed, map[string]float64{"total_minor": 30000, "overdue_minor": 30000})
	invoice := owed["invoices"].([]any)[0].(map[string]any)
	// 20 April to 1 June, the practice's today.
	minor(t, "invoice", invoice, map[string]float64{"balance_minor": 30000, "days_overdue": 42})
	minor(t, "client", owed["clients"].([]any)[0].(map[string]any),
		map[string]float64{"balance_minor": 30000, "overdue_minor": 30000, "invoice_count": 1, "oldest_days_overdue": 42})
}

func TestReportsRefuseANonsensePeriod(t *testing.T) {
	h := newHarness(t)
	token := h.signup("x@books.test")
	for _, path := range []string{
		"/v1/reports/profit-and-loss?from=2026-06-02&to=2026-06-01",
		"/v1/reports/profit-and-loss?from=June",
		"/v1/reports/cash?from=1900-01-01&to=2026-06-01",
		"/v1/reports/trial-balance?as_of=now",
		"/v1/reports/overview?months=0",
		"/v1/reports/overview?months=25",
		"/v1/reports/overview?months=six",
		"/v1/exports/journal.csv?from=2026-06-02&to=2026-06-01",
	} {
		if status, body := h.do(http.MethodGet, path, token, nil); status != http.StatusBadRequest {
			t.Errorf("%s = %d %v, want 400", path, status, body)
		}
	}
	// And nobody without a token reads any of it.
	for _, path := range []string{"/v1/reports/overview", "/v1/exports/journal.csv", "/v1/expenses"} {
		if status, _ := h.do(http.MethodGet, path, "", nil); status != http.StatusUnauthorized {
			t.Errorf("%s without a token = %d, want 401", path, status)
		}
	}
}

func TestANewPracticeHasEmptyReportsNotMissingOnes(t *testing.T) {
	h := newHarness(t)
	token := h.signup("new@books.test")
	for path, lists := range map[string][]string{
		"/v1/reports/profit-and-loss": {"revenue", "expenses"},
		"/v1/reports/receivables":     {"invoices", "clients"},
		"/v1/reports/cash":            {"by_instrument", "months"},
	} {
		body := h.must(http.StatusOK, http.MethodGet, path, token, nil)
		for _, list := range lists {
			if _, ok := body[list].([]any); !ok {
				t.Errorf("%s: %s is %v, want a list", path, list, body[list])
			}
		}
	}
}

// export fetches a CSV and returns it as rows keyed by column name.
func (b books) export(path string) (string, []map[string]string) {
	b.t.Helper()
	resp, raw := b.doRaw(http.MethodGet, "/v1/exports/"+path, b.token, nil, nil)
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/csv") {
		b.t.Fatalf("export %s = %d %s %s", path, resp.StatusCode, resp.Header.Get("Content-Type"), raw)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		b.t.Errorf("%s may be cached", path)
	}
	body, ok := strings.CutPrefix(raw, "\ufeff")
	if !ok {
		b.t.Errorf("%s has no byte-order mark, so Excel misreads Arabic", path)
	}
	records, err := csv.NewReader(strings.NewReader(body)).ReadAll()
	if err != nil {
		b.t.Fatalf("%s is not CSV: %v", path, err)
	}
	rows := []map[string]string{}
	for _, r := range records[1:] {
		row := map[string]string{}
		for i, name := range records[0] {
			row[name] = r[i]
		}
		rows = append(rows, row)
	}
	return resp.Header.Get("Content-Disposition"), rows
}

func TestExportsAgreeWithTheReports(t *testing.T) {
	b := newBooks(t)
	const year = "?from=2026-01-01&to=2026-12-31"

	name, journal := b.export("journal.csv?from=2026-05-01&to=2026-05-31")
	if !strings.Contains(name, `filename="coachpulse-journal-2026-05-01-to-2026-05-31.csv"`) {
		t.Errorf("file name = %s", name)
	}
	var debits, credits int
	for _, r := range journal {
		if !strings.HasPrefix(r["entry_date"], "2026-05-") {
			t.Errorf("an entry of %s is in May's export", r["entry_date"])
		}
		debits += atoi(t, r["debit_minor"])
		credits += atoi(t, r["credit_minor"])
	}
	if debits == 0 || debits != credits {
		t.Errorf("the exported journal does not balance: %d and %d", debits, credits)
	}

	_, payments := b.export("payments.csv" + year)
	sum := 0
	for _, r := range payments {
		sum += atoi(t, r["amount_minor"])
	}
	if len(payments) != 3 || sum != 20000 {
		t.Errorf("payments: %d rows adding up to %d, want 3 and 20000", len(payments), sum)
	}
	if last := payments[2]; last["type"] != "reversal" || last["amount"] != "-50.00" || last["received_on"] != "2026-05-03" {
		t.Errorf("reversal row = %v", last)
	}
	// Neither a name nor a reference can run as a formula in a spreadsheet.
	if payments[0]["client"] != "'=Dana, Rivers" || payments[0]["reference"] != "'+971 50 1" {
		t.Errorf("a typed cell could run as a formula: %v", payments[0])
	}

	_, expenses := b.export("expenses.csv" + year)
	sum = 0
	for _, r := range expenses {
		sum += atoi(t, r["amount_minor"])
	}
	if len(expenses) != 3 || sum != 30000 || expenses[2]["type"] != "void" || expenses[2]["notes"] != "personal" {
		t.Errorf("expenses = %v, adding up to %d", expenses, sum)
	}

	_, invoices := b.export("invoices.csv" + year)
	if len(invoices) != 1 || invoices[0]["total"] != "500.00" || invoices[0]["paid"] != "200.00" ||
		invoices[0]["balance"] != "300.00" || invoices[0]["status"] != "partially_paid" {
		t.Errorf("invoices = %v", invoices)
	}

	_, sessions := b.export("sessions.csv" + year)
	if len(sessions) != 1 || sessions[0]["date"] != "2026-05-10" || sessions[0]["start_time"] != "09:00" ||
		sessions[0]["attendance"] != "completed" || sessions[0]["credits_used"] != "1" {
		t.Errorf("sessions are not in the practice's own time: %v", sessions)
	}
}

// Voiding is a moment, and the file names the day it was where the practice is.
func TestAVoidInvoiceIsExportedOnThePracticesDay(t *testing.T) {
	b := newBooks(t)
	draft := b.must(http.StatusCreated, http.MethodPost, "/v1/invoices", b.token, map[string]any{
		"client_id": b.clientID,
		"lines":     []map[string]any{{"kind": "service", "description": "Plan", "quantity": 1, "unit_price_minor": 700}},
	})
	path := "/v1/invoices/" + draft["id"].(string)
	b.must(http.StatusOK, http.MethodPost, path+"/issue", b.token, map[string]any{"issue_date": "2026-05-20"})
	b.must(http.StatusOK, http.MethodPost, path+"/void", b.token, map[string]any{"reason": "wrong client"})
	if _, err := testsupport.OpenOwner(t).Raw().Exec(context.Background(),
		`UPDATE invoices SET voided_at = $2 WHERE id = $1`, draft["id"], oneAMInDubai); err != nil {
		t.Fatal(err)
	}

	_, rows := b.export("invoices.csv?from=2026-05-01&to=2026-05-31")
	if len(rows) != 1 || rows[0]["status"] != "void" || rows[0]["voided_on"] != "2026-06-01" || rows[0]["balance"] != "0.00" {
		t.Errorf("invoices = %v, want one void on 1 June in Dubai, owing nothing", rows)
	}
}

func atoi(t *testing.T, s string) int {
	t.Helper()
	n, sign := 0, 1
	if rest, ok := strings.CutPrefix(s, "-"); ok {
		s, sign = rest, -1
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			t.Fatalf("%q is not a whole number", s)
		}
		n = n*10 + int(r-'0')
	}
	return sign * n
}

func TestExpensesArePostedOnceAndVoidedNotEdited(t *testing.T) {
	b := newBooks(t)
	id := ids.New().String()
	body := map[string]any{"id": id, "amount_minor": 250, "category": "expense_other", "instrument": "digital_wallet"}

	first := b.must(http.StatusCreated, http.MethodPost, "/v1/expenses", b.token, body)
	if first["spent_on"] != "2026-06-01" {
		t.Errorf("an undated expense is dated %v, want the practice's today", first["spent_on"])
	}
	// The same expense again, as a retry under a new request.
	again := b.must(http.StatusCreated, http.MethodPost, "/v1/expenses", b.token, body)
	if again["journal_entry_id"] != first["journal_entry_id"] {
		t.Error("a retried expense was posted twice")
	}
	minor(t, "June", b.report("profit-and-loss"), map[string]float64{"operating_expenses_minor": 250})

	b.must(http.StatusOK, http.MethodPost, "/v1/expenses/"+id+"/void", b.token, map[string]any{})
	voided := b.must(http.StatusOK, http.MethodPost, "/v1/expenses/"+id+"/void", b.token, map[string]any{"reason": "again"})
	if voided["voided_at"] == nil || voided["void_reason"] != "" {
		t.Errorf("voiding twice changed the void: %v", voided)
	}
	minor(t, "June after the void", b.report("profit-and-loss"), map[string]float64{"operating_expenses_minor": 0})

	list := b.must(http.StatusOK, http.MethodGet, "/v1/expenses?from=2026-05-01&to=2026-05-31&category=expense_floor_rent", b.token, nil)
	if got := list["expenses"].([]any); len(got) != 1 || got[0].(map[string]any)["id"] != b.rentID {
		t.Errorf("filtered expenses = %v", got)
	}

	// Another practice sees none of it, and cannot take the id.
	other := b.signupSession("other@books.test").access
	b.must(http.StatusNotFound, http.MethodGet, "/v1/expenses/"+id, other, nil)
	b.must(http.StatusNotFound, http.MethodPost, "/v1/expenses/"+id+"/void", other, map[string]any{})
	if status, refused := b.do(http.MethodPost, "/v1/expenses", other, body); status != http.StatusConflict || errorCode(refused) != "id_already_used" {
		t.Errorf("another practice's id = %d %v", status, refused)
	}
}

func TestAnExpenseThatMakesNoSenseIsRefused(t *testing.T) {
	b := newBooks(t)
	upload := b.must(http.StatusCreated, http.MethodPost, "/v1/media/uploads", b.token, map[string]any{
		"kind": "receipt", "content_type": "image/jpeg", "byte_size": 1000})["object"].(map[string]any)["id"]
	for what, change := range map[string]map[string]any{
		"nothing spent":          {"amount_minor": 0},
		"a negative amount":      {"amount_minor": -5},
		"an unknown category":    {"category": "expense_yacht"},
		"an account not a cost":  {"category": "training_revenue"},
		"an unknown instrument":  {"instrument": "barter"},
		"another currency":       {"currency": "USD"},
		"a date far ahead":       {"spent_on": "2062-05-01"},
		"an unfinished receipt":  {"receipt_media_id": upload},
		"a receipt not uploaded": {"receipt_media_id": ids.New().String()},
	} {
		body := map[string]any{"amount_minor": 100, "category": "expense_other", "instrument": "cash"}
		for k, v := range change {
			body[k] = v
		}
		if status, out := b.do(http.MethodPost, "/v1/expenses", b.token, body); status != http.StatusBadRequest {
			t.Errorf("%s = %d %v, want 400", what, status, out)
		}
	}
}

func TestAReceiptIsAttachedOnceUploaded(t *testing.T) {
	b := newBooks(t)
	uploaded := func(token, kind string) string {
		out := b.must(http.StatusCreated, http.MethodPost, "/v1/media/uploads", token, map[string]any{
			"kind": kind, "content_type": "image/jpeg", "byte_size": 1000})
		id := out["object"].(map[string]any)["id"].(string)
		key := strings.TrimSuffix(strings.TrimPrefix(out["upload_url"].(string), "https://storage.test/"), "?signature=put")
		b.storage.stored[key] = media.StoredObject{Size: 1000, ContentType: "image/jpeg"}
		b.must(http.StatusOK, http.MethodPost, "/v1/media/"+id+"/confirm", token, nil)
		return id
	}
	path := "/v1/expenses/" + b.rentID + "/receipt"

	receipt := uploaded(b.token, "receipt")
	if got := b.must(http.StatusOK, http.MethodPut, path, b.token, map[string]any{"media_id": receipt}); got["receipt_media_id"] != receipt {
		t.Errorf("receipt = %v", got["receipt_media_id"])
	}
	b.must(http.StatusBadRequest, http.MethodPut, path, b.token, map[string]any{"media_id": uploaded(b.token, "other")})
	other := b.signupSession("other@books.test").access
	b.must(http.StatusBadRequest, http.MethodPut, path, b.token, map[string]any{"media_id": uploaded(other, "receipt")})
	if got := b.must(http.StatusOK, http.MethodPut, path, b.token, map[string]any{"media_id": nil}); got["receipt_media_id"] != nil {
		t.Errorf("the receipt was not removed: %v", got["receipt_media_id"])
	}
}

func TestATrainerAddsTheirOwnExpenseCategory(t *testing.T) {
	h := newHarness(t)
	token := h.signup("cats@books.test")

	id := ids.New().String()
	created := h.must(http.StatusCreated, http.MethodPost, "/v1/expense-categories", token, map[string]any{"id": id, "name": "  Music   licence "})
	if created["name"] != "Music licence" || created["code"] != "5600" || created["is_system"] != false {
		t.Errorf("category = %v", created)
	}
	again := h.must(http.StatusCreated, http.MethodPost, "/v1/expense-categories", token, map[string]any{"id": id, "name": "Music licence"})
	if again["code"] != "5600" {
		t.Errorf("a retried category was made twice: %v", again)
	}
	if status, body := h.do(http.MethodPost, "/v1/expense-categories", token, map[string]any{"name": "music LICENCE"}); status != http.StatusConflict || errorCode(body) != "category_exists" {
		t.Errorf("a second category by the same name = %d %v", status, body)
	}
	h.must(http.StatusBadRequest, http.MethodPost, "/v1/expense-categories", token, map[string]any{"name": " "})

	h.must(http.StatusCreated, http.MethodPost, "/v1/expenses", token, map[string]any{
		"amount_minor": 900, "category": created["slug"], "instrument": "cash"})
	pl := h.must(http.StatusOK, http.MethodGet, "/v1/reports/profit-and-loss", token, nil)
	if got := pl["expenses"].([]any); len(got) != 1 || got[0].(map[string]any)["name"] != "Music licence" {
		t.Errorf("the new category is missing from the profit and loss: %v", got)
	}

	list := h.must(http.StatusOK, http.MethodGet, "/v1/expense-categories", token, nil)["categories"].([]any)
	if len(list) != 8 || list[7].(map[string]any)["slug"] != "expense_other" {
		t.Errorf("categories = %v; want the seven seeded and one more, Other last", list)
	}
}
