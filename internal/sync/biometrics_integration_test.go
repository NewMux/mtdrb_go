//go:build integration

package sync_test

import (
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
)

// A slip of the tape is corrected by removing the reading and entering it
// again, with no signal, and two phones that both removed it agree.
func TestAMeasurementIsCorrectedOffline(t *testing.T) {
	f := setup(t)
	clientID, other, wrong, right := ids.New(), ids.New(), ids.New(), ids.New()
	record := func(id ids.ID, waist int) map[string]any {
		return map[string]any{"id": id, "client_id": clientID, "measured_on": "2026-05-01",
			"circumferences": map[string]int{"waist": waist, "Left Calf": 380}}
	}
	remove := map[string]any{"id": wrong, "client_id": clientID}
	applied(t, f.push(t,
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Dana"}),
		op(t, sync.OpCreateClient, may1, map[string]any{"id": other, "full_name": "Leo"}),
		op(t, sync.OpRecordBiometrics, may1.Add(time.Second), record(wrong, 1920)),
		op(t, sync.OpDeleteBiometrics, may1.Add(2*time.Second), remove),
		op(t, sync.OpRecordBiometrics, may1.Add(3*time.Second), record(right, 920)),
	))
	applied(t, f.push(t, op(t, sync.OpDeleteBiometrics, may1.Add(time.Minute), remove)))

	_, rows := f.pullFrom(t, "")
	entries := rows["biometric_entries"]
	if got := byID(entries, wrong); got == nil || got["deleted_at"] == nil {
		t.Errorf("the removed reading came back as %v", got)
	}
	got := byID(entries, right)
	if got == nil || got["deleted_at"] != nil {
		t.Fatalf("the corrected reading came back as %v", got)
	}
	if sites := got["circumferences"].(map[string]any); sites["waist"] != float64(920) || sites["left calf"] != float64(380) {
		t.Errorf("sites = %v", sites)
	}

	// Naming another client's reading removes nothing.
	result := f.push(t, op(t, sync.OpDeleteBiometrics, may1.Add(time.Hour), map[string]any{"id": right, "client_id": other}))
	if result.Rejected != 1 {
		t.Errorf("push = %+v", result.Results)
	}
}
