//go:build integration

package sync_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
)

// An expense written down with no signal is posted once however often it is
// sent, comes back to every device, and its void takes it out of the books.
func TestAnExpenseRecordedOfflineIsPostedOnce(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	start, first := f.pullFrom(t, "")

	// The categories to choose from are already on the device, and nothing
	// else of the chart of accounts is.
	if got := len(first["expense_categories"]); got != 7 {
		t.Fatalf("%d expense categories pulled, want 7", got)
	}
	for _, c := range first["expense_categories"] {
		if _, ok := c["code"]; ok {
			t.Errorf("an account code reached the device: %v", c)
		}
	}

	id := ids.New()
	data := map[string]any{"id": id, "spent_on": "2026-04-28", "amount_minor": 12000, "currency": "EUR",
		"category": "expense_equipment", "instrument": "cash", "vendor": "Rogue", "notes": "bands"}
	record := op(t, sync.OpRecordExpense, may1, data)
	applied(t, f.push(t, record))
	// Resent under the same operation id, and again under a new one.
	applied(t, f.push(t, record, op(t, sync.OpRecordExpense, may1.Add(time.Second), data)))

	spent := func() int64 {
		var total int64
		if err := f.tx(t, func(tx pgx.Tx) error {
			pl, err := f.ledger.ProfitAndLoss(ctx, tx, may1.AddDate(0, 0, -3), may1.AddDate(0, 0, -3), "EUR")
			total = pl.OperatingExpense
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return total
	}
	if got := spent(); got != 12000 {
		t.Errorf("28 April's expenses = %d, want 12000", got)
	}

	next, rows := f.pullFrom(t, start.Cursor)
	row := byID(rows["expenses"], id)
	if row == nil || row["spent_on"] != "2026-04-28" || row["vendor"] != "Rogue" || row["voided_at"] != nil {
		t.Fatalf("pulled expense = %v", row)
	}
	for _, private := range []string{"journal_entry_id", "created_by", "tenant_id"} {
		if _, ok := row[private]; ok {
			t.Errorf("%s reached the device", private)
		}
	}

	void := map[string]any{"expense_id": id, "reason": "returned"}
	applied(t, f.push(t, op(t, sync.OpVoidExpense, may1.Add(time.Minute), void)))
	applied(t, f.push(t, op(t, sync.OpVoidExpense, may1.Add(2*time.Minute), void)))
	if got := spent(); got != 0 {
		t.Errorf("after the void, 28 April's expenses = %d, want 0", got)
	}
	_, rows = f.pullFrom(t, next.Cursor)
	if row := byID(rows["expenses"], id); row == nil || row["voided_at"] == nil || row["void_reason"] != "returned" {
		t.Errorf("the void did not reach other devices: %v", row)
	}
}

func TestAnOfflineExpenseMustNameItselfAndItsDay(t *testing.T) {
	f := setup(t)
	result := f.push(t,
		op(t, sync.OpRecordExpense, may1, map[string]any{"spent_on": "2026-05-01", "amount_minor": 1, "category": "expense_other", "instrument": "cash"}),
		op(t, sync.OpRecordExpense, may1, map[string]any{"id": ids.New(), "amount_minor": 1, "category": "expense_other", "instrument": "cash"}),
		op(t, sync.OpVoidExpense, may1, map[string]any{"expense_id": ids.New()}),
	)
	if result.Rejected != 3 {
		t.Errorf("results = %+v, want three refusals", result.Results)
	}
}

// What the practice spends, and the accounts it keeps, are not a client's to
// see, though a client's app pulls through the same endpoint.
func TestAPortalClientPullsNoExpenses(t *testing.T) {
	f := setup(t)
	applied(t, f.push(t, op(t, sync.OpRecordExpense, may1, map[string]any{
		"id": ids.New(), "spent_on": "2026-05-01", "amount_minor": 500, "category": "expense_other", "instrument": "cash"})))

	if err := f.pool.InPortalTx(context.Background(), f.tenantID, ids.New(), func(tx pgx.Tx) error {
		out, err := f.sync.Pull(context.Background(), tx, nil, 0)
		if err != nil {
			return err
		}
		for _, c := range out.Changes {
			if c.Collection == "expenses" || c.Collection == "expense_categories" {
				t.Errorf("a client pulled %d rows of %s", len(c.Rows), c.Collection)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
