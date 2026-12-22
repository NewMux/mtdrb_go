//go:build integration

package api_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestANewPracticeIsOnboardedOnceWithItsVATRegistration(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@rivera.test")

	_, got := h.do(http.MethodGet, "/v1/settings", s.access, nil)
	if got["onboarded_at"] != nil || got["vat_registered"] != false {
		t.Fatalf("a new practice = %v", got)
	}

	// Saudi Arabia: a Sunday week and 15% VAT, unless told otherwise.
	_, got = h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{"country": "SA"})
	if got["vat_rate_bp"] != float64(1500) || got["week_start"] != float64(0) {
		t.Fatalf("after choosing SA = %v", got)
	}
	status, body := h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{"vat_registered": true})
	if status != http.StatusBadRequest {
		t.Fatalf("registered without a TRN = %d %v", status, body)
	}
	status, body = h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{
		"country": "AE", "vat_registered": true, "trn": "310123456700003",
	})
	if status != http.StatusBadRequest {
		t.Fatalf("a Saudi-shaped TRN was accepted for the UAE = %d %v", status, body)
	}
	status, got = h.do(http.MethodPatch, "/v1/settings", s.access, map[string]any{
		"country": "AE", "vat_registered": true, "trn": "100-1234-5670-0003", "prices_include_vat": true,
	})
	if status != http.StatusOK || got["trn"] != "100123456700003" || got["vat_rate_bp"] != float64(500) {
		t.Fatalf("UAE registration = %d %v", status, got)
	}

	status, first := h.do(http.MethodPost, "/v1/settings/onboarded", s.access, nil)
	if status != http.StatusOK || first["onboarded_at"] == nil {
		t.Fatalf("onboarded = %d %v", status, first)
	}
	_, second := h.do(http.MethodPost, "/v1/settings/onboarded", s.access, nil)
	if second["onboarded_at"] != first["onboarded_at"] {
		t.Fatalf("onboarding again moved the date: %v then %v", first["onboarded_at"], second["onboarded_at"])
	}
}

// The app's first-run set-up queues its requests when there is no signal and
// sends them later, each with the key it was queued under. A retry whose first
// answer was lost must find the first result, not make a second IBAN, a
// second price-list offer or a refused duplicate place.
func TestSetUpRequestsAreSafeToRetry(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@retry.test")

	requests := []struct {
		path, key, list, field string
		body                   map[string]any
	}{
		{"/v1/payment-methods", "setup-payment-0001", "/v1/payment-methods", "payment_methods", map[string]any{
			"kind": "bank_transfer", "label": "Bank transfer",
			"details": map[string]any{"account_holder": "Sam Rivera", "iban": "AE070331234567890123456"},
		}},
		{"/v1/locations", "setup-location-0001", "/v1/locations", "locations", map[string]any{
			"name": "Rivera Studio", "kind": "studio",
		}},
		{"/v1/package-offers", "setup-offer-0001", "/v1/package-offers", "offers", map[string]any{
			"name": "10 sessions", "kind": "session_pack", "credits": 10, "price_minor": 150000,
		}},
	}
	for _, r := range requests {
		headers := map[string]string{"Idempotency-Key": r.key}
		first, firstBody := h.doRaw(http.MethodPost, r.path, s.access, r.body, headers)
		if first.StatusCode != http.StatusCreated {
			t.Fatalf("%s = %d %s", r.path, first.StatusCode, firstBody)
		}
		again, againBody := h.doRaw(http.MethodPost, r.path, s.access, r.body, headers)
		if again.StatusCode != http.StatusCreated || again.Header.Get("Idempotent-Replay") != "true" {
			t.Fatalf("%s retried = %d %s (replay %q)", r.path, again.StatusCode, againBody, again.Header.Get("Idempotent-Replay"))
		}
		var a, b map[string]any
		if err := json.Unmarshal([]byte(firstBody), &a); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(againBody), &b); err != nil {
			t.Fatal(err)
		}
		if a["id"] != b["id"] {
			t.Errorf("%s: the retry answered %v, the first %v", r.path, b["id"], a["id"])
		}

		_, list := h.do(http.MethodGet, r.list, s.access, nil)
		if items, _ := list[r.field].([]any); len(items) != 1 {
			t.Errorf("%s after a retry: %d rows, want 1: %v", r.list, len(items), list)
		}
	}
}
