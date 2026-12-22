//go:build integration

package api_test

import (
	"net/http"
	"testing"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// The REST path is the same upsert the sync operation is: a PUT at the id the
// device minted, the status moved on its own, a goal reachable only through
// its own client's URL.
func TestAGoalOverREST(t *testing.T) {
	h := newHarness(t)
	s := h.signupSession("sam@goals.test")

	_, dana := h.do(http.MethodPost, "/v1/clients", s.access, map[string]any{"full_name": "Dana"})
	_, leo := h.do(http.MethodPost, "/v1/clients", s.access, map[string]any{"full_name": "Leo"})
	danaID, leoID := dana["id"].(string), leo["id"].(string)
	goalID := ids.New().String()
	path := "/v1/clients/" + danaID + "/goals/" + goalID

	body := map[string]any{
		"kind": "lose_weight", "metric": "body_weight", "title": "Lose 6 kg by 1 March",
		"baseline_value": 88000, "target_value": 82000, "starts_on": "2026-01-05", "target_date": "2026-03-01",
	}
	status, goal := h.do(http.MethodPut, path, s.access, body)
	if status != http.StatusOK || goal["id"] != goalID || goal["direction"] != "decrease" || goal["status"] != "active" {
		t.Fatalf("PUT = %d %v", status, goal)
	}
	// The same PUT again is the same goal, not a second one.
	if status, _ := h.do(http.MethodPut, path, s.access, body); status != http.StatusOK {
		t.Fatalf("PUT again = %d", status)
	}
	_, list := h.do(http.MethodGet, "/v1/clients/"+danaID+"/goals", s.access, nil)
	if goals, _ := list["goals"].([]any); len(goals) != 1 {
		t.Fatalf("goals = %v", list)
	}

	// Through another client's URL the goal does not exist.
	other := "/v1/clients/" + leoID + "/goals/" + goalID
	if status, _ := h.do(http.MethodPost, other+"/status", s.access, map[string]any{"status": "achieved"}); status != http.StatusNotFound {
		t.Errorf("status through another client's URL = %d, want 404", status)
	}
	if status, _ := h.do(http.MethodPut, other, s.access, body); status != http.StatusBadRequest {
		t.Errorf("moving a goal to another client = %d, want 400", status)
	}

	status, goal = h.do(http.MethodPost, path+"/status", s.access, map[string]any{"status": "achieved", "achieved_on": "2026-02-20"})
	if status != http.StatusOK || goal["status"] != "achieved" || goal["achieved_at"] == nil {
		t.Fatalf("achieved = %d %v", status, goal)
	}

	if status, _ := h.do(http.MethodDelete, path, s.access, nil); status != http.StatusNoContent {
		t.Fatalf("DELETE = %d", status)
	}
	_, list = h.do(http.MethodGet, "/v1/clients/"+danaID+"/goals", s.access, nil)
	if goals, _ := list["goals"].([]any); len(goals) != 0 {
		t.Errorf("a removed goal is still listed: %v", list)
	}

	// Another practice cannot see the client's goals or write at its URL.
	o := h.signupSession("kim@elsewhere.test")
	_, theirs := h.do(http.MethodGet, "/v1/clients/"+danaID+"/goals", o.access, nil)
	if goals, _ := theirs["goals"].([]any); len(goals) != 0 {
		t.Errorf("another practice listed %d goals", len(goals))
	}
	if status, _ := h.do(http.MethodPut, "/v1/clients/"+danaID+"/goals/"+ids.New().String(), o.access, body); status != http.StatusNotFound {
		t.Errorf("another practice gave the client a goal: %d, want 404", status)
	}
}
