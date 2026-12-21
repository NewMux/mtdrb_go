//go:build integration

package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// What a practice says about paying and cancelling reaches the client on the
// invoice, and an invoice already sent never changes its words.
func TestInvoicesCarryTheTermsOfTheDayTheyWereIssued(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@terms.test")

	_, got := h.do(http.MethodGet, "/v1/settings", s.access, nil)
	if got["invoice_due_days"] != nil || got["invoice_note"] != "" || got["cancellation_policy"] != "" {
		t.Fatalf("a new practice's terms = %v", got)
	}
	for field, bad := range map[string]any{
		"invoice_due_days": 366, "invoice_note": strings.Repeat("n", 1001),
		"cancellation_policy": strings.Repeat("p", 2001),
	} {
		if status, body := h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{field: bad}); status != http.StatusBadRequest {
			t.Errorf("%s out of range = %d %v", field, status, body)
		}
	}
	status, got := h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{
		"invoice_due_days": 7, "invoice_note": " Transfers take a day. ",
		"cancellation_policy": "Cancel 24 hours ahead.\nLater cancellations use a credit.",
	})
	if status != http.StatusOK || got["invoice_due_days"] != float64(7) || got["invoice_note"] != "Transfers take a day." {
		t.Fatalf("save the terms = %d %v", status, got)
	}

	invoiceID, share := h.issueSharedInvoice(s.access)
	_, invoice := h.do(http.MethodGet, "/v1/invoices/"+invoiceID, s.access, nil)
	issued, err1 := time.Parse(time.DateOnly, invoice["issue_date"].(string)[:10])
	due, err2 := time.Parse(time.DateOnly, invoice["due_date"].(string)[:10])
	if err1 != nil || err2 != nil || due.Sub(issued) != 7*24*time.Hour {
		t.Errorf("issued %v, due %v; want seven days apart", invoice["issue_date"], invoice["due_date"])
	}
	_, page := h.doRaw(http.MethodGet, "/public/invoices/"+share, "", nil, nil)
	for _, want := range []string{"Transfers take a day.", "Cancellation policy", "Later cancellations use a credit."} {
		if !strings.Contains(page, want) {
			t.Errorf("the shared page does not say %q", want)
		}
	}

	// Null clears the due date rule; leaving it out would not have.
	_, got = h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{
		"invoice_due_days": nil, "cancellation_policy": "New policy",
	})
	if got["invoice_due_days"] != nil || got["invoice_note"] != "Transfers take a day." {
		t.Errorf("after clearing the due days = %v", got)
	}
	_, page = h.doRaw(http.MethodGet, "/public/invoices/"+share, "", nil, nil)
	if strings.Contains(page, "New policy") || !strings.Contains(page, "Later cancellations use a credit.") {
		t.Error("changing the policy rewrote an invoice already sent")
	}
}

func TestPaymentMethodsAreEditedWithoutTouchingIssuedInvoices(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@iban.test")
	_, share := h.issueSharedInvoice(s.access)
	_, list := h.do(http.MethodGet, "/v1/payment-methods", s.access, nil)
	method := list["payment_methods"].([]any)[0].(map[string]any)
	path := "/v1/payment-methods/" + method["id"].(string)

	edited := map[string]any{
		"kind": "bank_transfer", "label": "Bank transfer", "is_default": true,
		"details": map[string]any{"account_holder": "Sam Coach", "iban": "ae07 0331 2345 6789 0123 456"},
	}
	status, body := h.do(http.MethodPut, path, s.access, edited)
	if status != http.StatusOK || body["details"].(map[string]any)["iban"] != "AE070331234567890123456" {
		t.Fatalf("edit = %d %v", status, body)
	}
	if _, page := h.doRaw(http.MethodGet, "/public/invoices/"+share, "", nil, nil); !strings.Contains(page, "DE89370400440532013000") {
		t.Error("changing the IBAN changed an invoice already sent")
	}

	// One digit wrong is a client's transfer sent to nobody.
	edited["details"] = map[string]any{"iban": "AE070331234567890123457"}
	if status, body = h.do(http.MethodPut, path, s.access, edited); status != http.StatusBadRequest {
		t.Errorf("a mistyped IBAN = %d %v", status, body)
	}

	// A second default takes over from the first rather than being refused.
	if status, body = h.do(http.MethodPut, "/v1/payment-methods/"+ids.New().String(), s.access, map[string]any{
		"kind": "cash", "label": "Cash", "is_default": true,
	}); status != http.StatusOK {
		t.Fatalf("add under a device's id = %d %v", status, body)
	}
	_, list = h.do(http.MethodGet, "/v1/payment-methods", s.access, nil)
	methods := list["payment_methods"].([]any)
	if len(methods) != 2 || methods[0].(map[string]any)["label"] != "Cash" || methods[1].(map[string]any)["is_default"] != false {
		t.Errorf("after a new default = %v", methods)
	}

	// Another practice cannot write to it, whoever knows its id.
	other := h.signupSession("eve@iban.test")
	edited["details"] = map[string]any{}
	if status, body = h.do(http.MethodPut, path, other.access, edited); status != http.StatusConflict {
		t.Errorf("another practice's save = %d %v", status, body)
	}
}

func TestSessionTypesAreEditedArchivedAndRestored(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@types.test")
	const base = "/v1/sessions/session-types"
	_, list := h.do(http.MethodGet, base, s.access, nil)
	types := list["session_types"].([]any)
	if len(types) < 2 {
		t.Fatalf("a new practice has %d session types", len(types))
	}
	first := types[0].(map[string]any)
	id, name := first["id"].(string), first["name"].(string)

	status, body := h.do(http.MethodPut, base+"/"+id, s.access, map[string]any{
		"name": "Long one", "duration_minutes": 90, "capacity": 2, "credit_cost": 2, "colour": "#0E7C86",
	})
	if status != http.StatusOK || body["duration_minutes"] != float64(90) || body["credit_cost"] != float64(2) {
		t.Fatalf("edit = %d %v", status, body)
	}
	if status, body = h.do(http.MethodPut, base+"/"+id, s.access, map[string]any{
		"name": "Long one", "duration_minutes": 90, "colour": "teal",
	}); status != http.StatusBadRequest {
		t.Errorf("a colour that is not one = %d %v", status, body)
	}
	if status, body = h.do(http.MethodPut, base+"/"+id, s.access, map[string]any{
		"name": strings.ToUpper(types[1].(map[string]any)["name"].(string)), "duration_minutes": 60,
	}); status != http.StatusConflict || errorCode(body) != "session_type_exists" {
		t.Errorf("a name in use = %d %v", status, body)
	}

	// Archiving frees the name; the archived one cannot come back while it is
	// taken, and the last one left cannot go.
	for i, raw := range types {
		status, body = h.do(http.MethodDelete, base+"/"+raw.(map[string]any)["id"].(string), s.access, nil)
		if last := i == len(types)-1; last {
			if status != http.StatusConflict || errorCode(body) != "last_session_type" {
				t.Errorf("archiving the last type = %d %v", status, body)
			}
		} else if status != http.StatusOK || body["archived_at"] == nil {
			t.Errorf("archive = %d %v", status, body)
		}
	}
	if status, body = h.do(http.MethodPost, base, s.access, map[string]any{
		"name": "Long one", "duration_minutes": 45,
	}); status != http.StatusCreated {
		t.Fatalf("reuse an archived name (was %q) = %d %v", name, status, body)
	}
	if status, body = h.do(http.MethodPost, base+"/"+id+"/restore", s.access, nil); status != http.StatusConflict {
		t.Errorf("restore over a taken name = %d %v", status, body)
	}
	if status, body = h.do(http.MethodPost, base+"/"+types[1].(map[string]any)["id"].(string)+"/restore", s.access, nil); status != http.StatusOK || body["archived_at"] != nil {
		t.Errorf("restore = %d %v", status, body)
	}
}
