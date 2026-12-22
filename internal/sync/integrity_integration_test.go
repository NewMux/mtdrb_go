//go:build integration

package sync_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/sync"
)

// The defects in this file were each reproduced before they were fixed: a
// replayed payment recorded twice, a reversal and a medical clearance that
// never reached a device, a cursor that skipped a row committed out of order,
// and a programme wiped by a device that had never seen its structure.

// invoiceFor issues a one-line service invoice for a new client.
func (f fixture) invoiceFor(t *testing.T, totalMinor int64) ids.ID {
	t.Helper()
	ctx := context.Background()
	var invoiceID ids.ID
	if err := f.tx(t, func(tx pgx.Tx) error {
		client, err := f.deps.CRM.Create(ctx, tx, f.tenantID, crm.CreateInput{FullName: "Dana"})
		if err != nil {
			return err
		}
		draft, err := f.deps.Billing.CreateDraft(ctx, tx, f.tenantID, billing.CreateDraftInput{
			ClientID: client.ID,
			Lines: []billing.DraftLineInput{{
				Kind: billing.LineService, Description: "Assessment", Quantity: 1, UnitPriceMinor: totalMinor,
			}},
		})
		if err != nil {
			return err
		}
		issued, err := f.deps.Billing.Issue(ctx, tx, f.tenantID, billing.IssueInput{InvoiceID: draft.ID, IssueDate: may1})
		invoiceID = issued.ID
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return invoiceID
}

func (f fixture) invoice(t *testing.T, id ids.ID) (billing.Invoice, int) {
	t.Helper()
	var inv billing.Invoice
	var payments int
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		if inv, err = f.deps.Billing.GetInvoice(context.Background(), tx, id); err != nil {
			return err
		}
		return tx.QueryRow(context.Background(),
			`SELECT count(*) FROM payments WHERE invoice_id = $1`, id).Scan(&payments)
	}); err != nil {
		t.Fatal(err)
	}
	return inv, payments
}

func (f fixture) pullFrom(t *testing.T, cursor string) (sync.PullResult, map[string][]map[string]any) {
	t.Helper()
	var out sync.PullResult
	if err := f.tx(t, func(tx pgx.Tx) error {
		c, err := sync.DecodeCursor(cursor)
		if err != nil {
			return err
		}
		out, err = f.sync.Pull(context.Background(), tx, c, 0)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	rows := map[string][]map[string]any{}
	for _, ch := range out.Changes {
		for _, raw := range ch.Rows {
			var row map[string]any
			if err := json.Unmarshal(raw, &row); err != nil {
				t.Fatal(err)
			}
			rows[ch.Collection] = append(rows[ch.Collection], row)
		}
	}
	return out, rows
}

// A partial cash payment whose acknowledgement is lost is resent by the
// outbox. It used to be recorded again: 40.00 paid twice on a 100.00 invoice.
func TestAReplayedPaymentIsRecordedOnce(t *testing.T) {
	f := setup(t)
	invoiceID := f.invoiceFor(t, 10000)

	pay := op(t, sync.OpRecordPayment, may1, map[string]any{
		"invoice_id": invoiceID, "amount_minor": 4000, "currency": "EUR", "instrument": "cash",
	})
	first := f.push(t, pay)
	applied(t, first)
	for attempt := range 2 {
		replay := f.push(t, pay)
		applied(t, replay)
		if string(replay.Results[0].Result) != string(first.Results[0].Result) {
			t.Errorf("replay %d answered differently from the original:\n%s\n%s",
				attempt, replay.Results[0].Result, first.Results[0].Result)
		}
	}

	inv, payments := f.invoice(t, invoiceID)
	if payments != 1 || inv.PaidMinor != 4000 || inv.Status != billing.InvoicePartiallyPaid {
		t.Fatalf("three pushes of one payment: %d payments, paid %d, status %s", payments, inv.PaidMinor, inv.Status)
	}
}

// A replay of the payment that settled an invoice is the same payment, not a
// conflict to show the trainer.
func TestAReplayedSettlingPaymentIsNotAConflict(t *testing.T) {
	f := setup(t)
	invoiceID := f.invoiceFor(t, 8000)
	pay := op(t, sync.OpRecordPayment, may1, map[string]any{
		"invoice_id": invoiceID, "amount_minor": 8000, "currency": "EUR", "instrument": "cash",
	})
	applied(t, f.push(t, pay))
	replay := f.push(t, pay)
	if replay.Applied != 1 || replay.Conflicts != 0 {
		t.Fatalf("replay of a settling payment: %+v", replay.Results)
	}
}

// The device's payment id is kept, so the same payment arriving under a
// different operation id (an outbox rebuilt after a crash) is still one
// payment.
func TestAPaymentKeepsTheDevicesID(t *testing.T) {
	f := setup(t)
	invoiceID := f.invoiceFor(t, 10000)
	paymentID := ids.New()
	data := map[string]any{
		"id": paymentID, "invoice_id": invoiceID, "amount_minor": 2500, "currency": "EUR", "instrument": "bank_transfer",
	}
	r := f.push(t, op(t, sync.OpRecordPayment, may1, data))
	applied(t, r)
	var result billing.PaymentResult
	if err := json.Unmarshal(r.Results[0].Result, &result); err != nil {
		t.Fatal(err)
	}
	if result.Payment.ID != paymentID {
		t.Fatalf("payment id = %s, want the device's %s", result.Payment.ID, paymentID)
	}
	applied(t, f.push(t, op(t, sync.OpRecordPayment, may1, data)))
	if inv, payments := f.invoice(t, invoiceID); payments != 1 || inv.PaidMinor != 2500 {
		t.Fatalf("one payment under two operation ids: %d payments, paid %d", payments, inv.PaidMinor)
	}
}

// An operation id names one intent. Reusing it for another is a device bug,
// and answering with the first operation's result would hide it.
func TestAnOperationIDReusedForAnotherTypeIsRejected(t *testing.T) {
	f := setup(t)
	clientID := ids.New()
	first := op(t, sync.OpCreateClient, may1, map[string]any{"id": clientID, "full_name": "Dana"})
	applied(t, f.push(t, first))
	// A well-formed update, which would apply under an id of its own.
	reused := op(t, sync.OpUpdateClient, may1, map[string]any{"client_id": clientID, "full_name": "Sam"})
	reused.ID = first.ID
	r := f.push(t, reused)
	if r.Rejected != 1 {
		t.Fatalf("a reused operation id was %s", r.Results[0].Status)
	}
}

// A payment entered in error is reversed from the device. The invoice is owed
// again, the replay does nothing more, and every device hears about it.
func TestAPaymentIsReversedOfflineAndEveryDeviceHears(t *testing.T) {
	f := setup(t)
	invoiceID := f.invoiceFor(t, 10000)
	paymentID := ids.New()
	applied(t, f.push(t, op(t, sync.OpRecordPayment, may1, map[string]any{
		"id": paymentID, "invoice_id": invoiceID, "amount_minor": 4000, "currency": "EUR", "instrument": "cash",
	})))
	before, _ := f.pullFrom(t, "")

	reversalID := ids.New()
	reverse := op(t, sync.OpReversePayment, may1.Add(time.Hour), map[string]any{
		"id": reversalID, "payment_id": paymentID, "reason": "entered twice",
	})
	applied(t, f.push(t, reverse))
	applied(t, f.push(t, reverse))

	inv, payments := f.invoice(t, invoiceID)
	if payments != 2 || inv.PaidMinor != 0 || inv.Status != billing.InvoiceIssued {
		t.Fatalf("after one reversal: %d payment rows, paid %d, status %s", payments, inv.PaidMinor, inv.Status)
	}

	_, rows := f.pullFrom(t, before.Cursor)
	var original, compensating map[string]any
	for _, p := range rows["payments"] {
		switch p["id"] {
		case paymentID.String():
			original = p
		case reversalID.String():
			compensating = p
		}
	}
	if original == nil || original["reversed_by"] != reversalID.String() {
		t.Fatalf("the reversed payment did not come back on the next pull: %v", rows["payments"])
	}
	if compensating == nil || compensating["reverses_id"] != paymentID.String() {
		t.Fatalf("the reversing payment did not come back on the next pull: %v", rows["payments"])
	}

	// The full amount can now be paid: the reversal is not money received.
	applied(t, f.push(t, op(t, sync.OpRecordPayment, may1.Add(2*time.Hour), map[string]any{
		"invoice_id": invoiceID, "amount_minor": 10000, "currency": "EUR", "instrument": "bank_transfer",
	})))
	if inv, _ := f.invoice(t, invoiceID); inv.Status != billing.InvoiceSettled || inv.PaidMinor != 10000 {
		t.Fatalf("after paying in full: status %s, paid %d", inv.Status, inv.PaidMinor)
	}
}

// Recording a medical clearance changes a PAR-Q row a device already holds.
func TestAMedicalClearanceReachesDevices(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	var clientID, responseID ids.ID
	if err := f.tx(t, func(tx pgx.Tx) error {
		client, err := f.deps.CRM.Create(ctx, tx, f.tenantID, crm.CreateInput{FullName: "Dana"})
		if err != nil {
			return err
		}
		clientID = client.ID
		answers := make([]crm.ParQAnswer, 0, len(crm.StandardParQQuestions))
		for i, q := range crm.StandardParQQuestions {
			answers = append(answers, crm.ParQAnswer{Question: q, Yes: i == 0})
		}
		r, err := f.deps.CRM.SubmitParQ(ctx, tx, f.tenantID, clientID, answers)
		responseID = r.ID
		return err
	}); err != nil {
		t.Fatal(err)
	}
	before, _ := f.pullFrom(t, "")

	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := f.deps.CRM.RecordMedicalClearance(ctx, tx, clientID, responseID, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	_, rows := f.pullFrom(t, before.Cursor)
	if len(rows["parq_responses"]) != 1 || rows["parq_responses"][0]["cleared_at"] == nil {
		t.Fatalf("the clearance did not come back on the next pull: %v", rows["parq_responses"])
	}
}

// A long transaction numbers its row first and commits last. A pull that ran
// in between used to advance past the long transaction's row, and the device
// never received it.
func TestTheCursorNeverSkipsARowCommittedOutOfOrder(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	start, _ := f.pullFrom(t, "")

	slow, err := f.pool.Raw().Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = slow.Rollback(ctx) }()
	if _, err := slow.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, f.tenantID.String()); err != nil {
		t.Fatal(err)
	}
	slowID := ids.New()
	if _, err := f.deps.CRM.Create(ctx, slow, f.tenantID, crm.CreateInput{ID: &slowID, FullName: "Slow"}); err != nil {
		t.Fatal(err)
	}

	// A quick transaction numbers its row later and commits first.
	quickID := ids.New()
	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := f.deps.CRM.Create(ctx, tx, f.tenantID, crm.CreateInput{ID: &quickID, FullName: "Quick"})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	middle, rows := f.pullFrom(t, start.Cursor)
	for _, c := range rows["clients"] {
		if c["id"] == slowID.String() {
			t.Fatal("a pull returned a row from a transaction that has not committed")
		}
	}

	if err := slow.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	_, rows = f.pullFrom(t, middle.Cursor)
	seen := map[any]bool{}
	for _, c := range rows["clients"] {
		seen[c["id"]] = true
	}
	if !seen[slowID.String()] {
		t.Fatal("the row committed out of order was skipped by the cursor and never delivered")
	}
	if !seen[quickID.String()] {
		// Held back while the slow writer was open; delivered now.
		t.Fatal("the quick transaction's row was not delivered once the slow one committed")
	}
}

// A device that never pulled a programme's structure (one synced before the
// structure travelled with the programme) holds it as empty. Renaming the
// programme there must not delete every block on the server.
func TestAProgramSaveOnlyRemovesWhatTheDeviceRemoved(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	squat, bench := f.exercise(t, "Back Squat"), f.exercise(t, "Bench Press")
	programID, blockID, dayA, dayB, rxA, rxB := ids.New(), ids.New(), ids.New(), ids.New(), ids.New(), ids.New()
	applied(t, f.push(t, op(t, sync.OpSaveProgram, may1, programDoc(programID, blockID, "Strength",
		day(dayA, "Day A", rx{"id": rxA, "exercise_id": squat, "target_sets": 5}),
		day(dayB, "Day B", rx{"id": rxB, "exercise_id": bench, "target_sets": 3}),
	))))

	count := func() (blocks, days, prescriptions int) {
		t.Helper()
		if err := f.tx(t, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `
				SELECT (SELECT count(*) FROM program_blocks WHERE program_id = $1),
				       (SELECT count(*) FROM program_days d JOIN program_blocks b ON b.id = d.block_id WHERE b.program_id = $1),
				       (SELECT count(*) FROM program_exercises)`, programID).Scan(&blocks, &days, &prescriptions)
		}); err != nil {
			t.Fatal(err)
		}
		return
	}

	// The device with no structure renames it, saying it removed nothing.
	blind := map[string]any{
		"id": programID, "name": "Strength (renamed)", "description": "", "is_template": false,
		"blocks": []any{}, "removed_ids": []any{},
	}
	applied(t, f.push(t, op(t, sync.OpSaveProgram, may1.Add(time.Minute), blind)))
	if b, d, p := count(); b != 1 || d != 2 || p != 2 {
		t.Fatalf("a blind rename pruned the programme to %d blocks, %d days, %d prescriptions", b, d, p)
	}

	// A device that knew Day B and removed it removes exactly that.
	edit := programDoc(programID, blockID, "Strength (renamed)",
		day(dayA, "Day A", rx{"id": rxA, "exercise_id": squat, "target_sets": 5}))
	edit["removed_ids"] = []any{dayB, rxB}
	applied(t, f.push(t, op(t, sync.OpSaveProgram, may1.Add(2*time.Minute), edit)))
	if b, d, p := count(); b != 1 || d != 1 || p != 1 {
		t.Fatalf("removing Day B left %d blocks, %d days, %d prescriptions", b, d, p)
	}
}

// An old app sends the whole document and no removed_ids. An empty document
// over a programme that has blocks is the null-structure device, not a
// trainer who deleted everything, and is refused rather than obeyed.
func TestAnEmptyWholeDocumentIsRefusedOverAProgrammeWithBlocks(t *testing.T) {
	f := setup(t)
	squat := f.exercise(t, "Back Squat")
	programID, blockID, dayA := ids.New(), ids.New(), ids.New()
	applied(t, f.push(t, op(t, sync.OpSaveProgram, may1, programDoc(programID, blockID, "Strength",
		day(dayA, "Day A", rx{"id": ids.New(), "exercise_id": squat, "target_sets": 5})))))

	r := f.push(t, op(t, sync.OpSaveProgram, may1.Add(time.Minute), map[string]any{
		"id": programID, "name": "Strength", "description": "", "is_template": false, "blocks": []any{},
	}))
	if r.Conflicts != 1 || r.Results[0].Code != "stale_program" {
		t.Fatalf("an empty document over a built programme was %s (%s)", r.Results[0].Status, r.Results[0].Code)
	}

	// Clearing a programme on purpose says so.
	applied(t, f.push(t, op(t, sync.OpSaveProgram, may1.Add(2*time.Minute), map[string]any{
		"id": programID, "name": "Strength", "description": "", "is_template": false, "blocks": []any{},
		"removed_ids": []any{blockID},
	})))
}
