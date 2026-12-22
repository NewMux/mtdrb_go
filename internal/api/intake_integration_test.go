//go:build integration

package api_test

import (
	"net/http"
	"testing"
)

// A mistyped phone number has to be fixable, and so does one that should not
// be there at all. Sending null for a field clears it; leaving the field out
// leaves it alone. Before the patch type, null decoded exactly like an absent
// key and nothing could ever be cleared.
func TestEditingAClientClearsWhatIsSentAsNull(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("ria@intake.test")

	status, created := h.do(http.MethodPost, "/v1/clients", s.access, map[string]any{
		"full_name": "Dana Rivers", "phone": "+971 50 123 4567", "email": "dana@example.com",
		"date_of_birth": "1990-04-02", "emergency_contact_name": "Sam Rivers",
		"emergency_contact_phone": "+971 50 765 4321", "default_rate_minor": 30000,
	})
	if status != http.StatusCreated {
		t.Fatalf("create = %d %v", status, created)
	}
	path := "/v1/clients/" + created["id"].(string)

	status, edited := h.do(http.MethodPatch, path, s.access, map[string]any{
		"phone": nil, "date_of_birth": nil, "default_rate_minor": nil, "status": "paused",
	})
	if status != http.StatusOK {
		t.Fatalf("patch = %d %v", status, edited)
	}
	for _, cleared := range []string{"phone", "date_of_birth", "default_rate_minor"} {
		if v, ok := edited[cleared]; ok && v != nil {
			t.Errorf("%s = %v after sending null, want it cleared", cleared, v)
		}
	}
	if edited["email"] != "dana@example.com" || edited["emergency_contact_name"] != "Sam Rivers" {
		t.Errorf("fields left out of the patch changed: %v", edited)
	}
	if edited["status"] != "paused" {
		t.Errorf("status = %v, want paused", edited["status"])
	}

	// The name and the notes cannot be null, and apps already in the field
	// send null for them to mean "not this one": it leaves them alone.
	status, kept := h.do(http.MethodPatch, path, s.access, map[string]any{"full_name": nil, "notes": "Left knee"})
	if status != http.StatusOK || kept["full_name"] != "Dana Rivers" || kept["notes"] != "Left knee" {
		t.Errorf("null name = %d %v, want the name kept and the notes set", status, kept)
	}
}
