package subscription

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

var now = time.Date(2026, 6, 17, 12, 0, 0, 0, time.UTC)

func at(d time.Duration) *time.Time { t := now.Add(d); return &t }

func TestATrialLapsesTheInstantItEnds(t *testing.T) {
	trial := State{Plan: PlanTrial, Status: StatusActive, TrialEndsAt: at(time.Hour)}
	if trial.Lapsed(now) {
		t.Fatal("a trial with an hour left has not lapsed")
	}
	if !trial.Lapsed(now.Add(time.Hour)) {
		t.Fatal("a trial lapses the instant it ends")
	}
}

func TestStarterIsNoLongerAPlan(t *testing.T) {
	if Plan("starter").Valid() {
		t.Fatal("there is one plan: starter must not be accepted")
	}
	if !PlanTrial.Valid() || !PlanPro.Valid() {
		t.Fatal("trial and pro are the plan's states")
	}
}

func TestWhenAPaidPlanLapses(t *testing.T) {
	cases := []struct {
		name  string
		state State
		want  bool
	}{
		{"active", State{Plan: PlanPro, Status: StatusActive}, false},
		{"past due is a grace period", State{Plan: PlanPro, Status: StatusPastDue}, false},
		{"cancelled", State{Plan: PlanPro, Status: StatusCancelled}, true},
		{"cancelling, period not over", State{Plan: PlanPro, Status: StatusActive, CancelAtPeriodEnd: true,
			RenewsOn: at(0)}, false},
		{"cancelling, period over", State{Plan: PlanPro, Status: StatusActive, CancelAtPeriodEnd: true,
			RenewsOn: at(-48 * time.Hour)}, true},
	}
	for _, c := range cases {
		if got := c.state.Lapsed(now); got != c.want {
			t.Errorf("%s: lapsed = %v, want %v", c.name, got, c.want)
		}
	}
}

func lapsedOwner() tenancy.Principal {
	return tenancy.Principal{
		TenantID: ids.New(), SubjectID: ids.New(), Kind: tenancy.KindUser, Role: "owner",
		Plan: string(PlanTrial), PlanStatus: string(StatusActive), TrialEndsAt: at(-time.Minute),
	}
}

func TestReadOnlyWhenLapsedRefusesWritesOnlyWhenEnforced(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	guard := ReadOnlyWhenLapsed(clock.Fixed{T: now}, true)(ok)

	for method, want := range map[string]int{
		http.MethodGet:  http.StatusNoContent,
		http.MethodPost: http.StatusPaymentRequired,
	} {
		req := httptest.NewRequest(method, "/v1/sync/push", nil)
		req = req.WithContext(tenancy.WithPrincipal(req.Context(), lapsedOwner()))
		rec := httptest.NewRecorder()
		guard.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Errorf("%s: status %d, want %d", method, rec.Code, want)
		}
	}
}

// With no way to pay in the app, a lapsed trial must not stop anything.
func TestReadOnlyWhenLapsedLetsEverythingThroughWhenNotEnforced(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	guard := ReadOnlyWhenLapsed(clock.Fixed{T: now}, false)(ok)

	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPatch, http.MethodDelete} {
		req := httptest.NewRequest(method, "/v1/sync/push", nil)
		req = req.WithContext(tenancy.WithPrincipal(req.Context(), lapsedOwner()))
		rec := httptest.NewRecorder()
		guard.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Errorf("%s: status %d, want %d", method, rec.Code, http.StatusNoContent)
		}
	}
}
