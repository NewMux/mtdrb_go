//go:build integration

package sync_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Session types and payment methods made with no signal arrive under the
// device's ids, can be booked in the same batch, and an archive reaches every
// other device.
func TestWhatThePracticeSellsIsEditedOffline(t *testing.T) {
	f := setup(t)
	typeID, spare, bank, cash, clientID, sessionID := ids.New(), ids.New(), ids.New(), ids.New(), ids.New(), ids.New()
	start, _ := f.pullFrom(t, "")

	applied(t, f.push(t,
		op(t, sync.OpSaveSessionType, may1, map[string]any{
			"id": typeID, "name": "Small group", "duration_minutes": 45, "capacity": 6, "credit_cost": 1, "colour": "#2E7D32",
		}),
		op(t, sync.OpSaveSessionType, may1, map[string]any{"id": spare, "name": "Spare", "duration_minutes": 30}),
		op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Morgan"}),
		op(t, sync.OpBookSession, may1.Add(time.Second), map[string]any{
			"id": sessionID, "session_type_id": typeID, "starts_at": may1.Add(48 * time.Hour),
			"client_ids": []ids.ID{clientID}, "attendee_ids": []ids.ID{ids.New()},
		}),
		op(t, sync.OpSavePaymentMethod, may1, map[string]any{
			"id": bank, "kind": "bank_transfer", "label": "Bank transfer", "is_default": true,
			"details": map[string]any{"iban": "AE07 0331 2345 6789 0123 456"},
		}),
		op(t, sync.OpSavePaymentMethod, may1.Add(time.Second), map[string]any{
			"id": cash, "kind": "cash", "label": "Cash", "is_default": true,
		}),
	))
	next, rows := f.pullFrom(t, start.Cursor)
	if got := byID(rows["session_types"], typeID); got == nil || got["duration_minutes"] != float64(45) || got["colour"] != "#2E7D32" {
		t.Errorf("the session type came back as %v", got)
	}
	got := byID(rows["payment_methods"], bank)
	if got == nil || got["is_default"] != false || got["details"].(map[string]any)["iban"] != "AE070331234567890123456" {
		t.Errorf("the bank details came back as %v", got)
	}
	if _, leaked := got["tenant_id"]; leaked {
		t.Error("the projection sends tenant_id")
	}

	// Archived twice, then edited from a device that had not heard.
	applied(t, f.push(t,
		op(t, sync.OpArchivePaymentMethod, may1.Add(time.Hour), map[string]any{"payment_method_id": bank}),
		op(t, sync.OpArchivePaymentMethod, may1.Add(2*time.Hour), map[string]any{"payment_method_id": bank}),
		op(t, sync.OpSavePaymentMethod, may1.Add(3*time.Hour), map[string]any{
			"id": bank, "kind": "bank_transfer", "label": "Back again?", "is_default": true,
		}),
		op(t, sync.OpArchiveSessionType, may1.Add(time.Hour), map[string]any{"session_type_id": typeID, "archived": true}),
		op(t, sync.OpArchiveSessionType, may1.Add(2*time.Hour), map[string]any{"session_type_id": typeID, "archived": true}),
	))
	_, rows = f.pullFrom(t, next.Cursor)
	if got := byID(rows["payment_methods"], bank); got == nil || got["archived_at"] == nil || got["label"] != "Bank transfer" {
		t.Errorf("the archived method came back as %v", got)
	}
	if got := byID(rows["payment_methods"], cash); got != nil && got["is_default"] != true {
		t.Errorf("an edit of an archived method took the default from a live one: %v", got)
	}
	if got := byID(rows["session_types"], typeID); got == nil || got["archived_at"] == nil {
		t.Errorf("the archived type came back as %v", got)
	}
	r := f.push(t, op(t, sync.OpArchiveSessionType, may1.Add(3*time.Hour), map[string]any{"session_type_id": spare, "archived": true}))
	if r.Conflicts != 1 || r.Results[0].Code != "last_session_type" {
		t.Errorf("archiving the last type = %+v", r.Results)
	}
}

// Whoever can change where the money goes can redirect it, so the outbox is
// held to the same rule as the endpoint: the owner alone.
func TestOnlyTheOwnerChangesHowThePracticeIsPaid(t *testing.T) {
	f := setup(t)
	push := func(kind tenancy.Kind, role string, typ sync.OperationType, data map[string]any) sync.OperationResult {
		t.Helper()
		var result sync.PushResult
		ctx := tenancy.WithPrincipal(context.Background(), tenancy.Principal{TenantID: f.tenantID, Kind: kind, Role: role})
		if err := f.tx(t, func(tx pgx.Tx) error {
			var err error
			result, err = f.sync.Push(ctx, tx, f.tenantID, f.deps, []sync.Operation{op(t, typ, may1, data)}, nil)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return result.Results[0]
	}
	method := map[string]any{"id": ids.New(), "kind": "cash", "label": "Cash"}
	sessionType := map[string]any{"id": ids.New(), "name": "Duo", "duration_minutes": 60}

	if r := push(tenancy.KindUser, "trainer", sync.OpSavePaymentMethod, method); r.Status != "rejected" {
		t.Errorf("a member changed the payment details: %+v", r)
	}
	if r := push(tenancy.KindUser, "owner", sync.OpSavePaymentMethod, method); r.Status != "applied" {
		t.Errorf("the owner could not: %+v", r)
	}
	if r := push(tenancy.KindUser, "trainer", sync.OpArchivePaymentMethod, map[string]any{"payment_method_id": method["id"]}); r.Status != "rejected" {
		t.Errorf("a member removed the payment details: %+v", r)
	}
	if r := push(tenancy.KindClient, "", sync.OpSaveSessionType, sessionType); r.Status != "rejected" {
		t.Errorf("a portal client changed what the practice sells: %+v", r)
	}
	if r := push(tenancy.KindUser, "trainer", sync.OpSaveSessionType, sessionType); r.Status != "applied" {
		t.Errorf("a trainer could not add a session type: %+v", r)
	}
}
