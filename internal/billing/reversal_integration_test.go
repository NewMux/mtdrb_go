//go:build integration

package billing_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/ledger"
)

// A payment entered in error is reversed by a compensating row. That row is
// a correction, not money received: counting it as paid used to report 80.00
// paid on an invoice that had received nothing, and refuse the real payment
// as an overpayment.
func TestAReversedPaymentIsNotCountedAsPaid(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID := f.newClient(t, "Client A")
	draft := f.packDraft(t, clientID)

	var issued billing.Invoice
	var payment billing.Payment
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		if issued, err = f.svc.Issue(ctx, tx, f.tenantID, billing.IssueInput{InvoiceID: draft.ID, IssueDate: mar1}); err != nil {
			return err
		}
		paid, err := f.svc.RecordPayment(ctx, tx, f.tenantID, billing.RecordPaymentInput{
			InvoiceID: issued.ID, Amount: eur(20000), Instrument: ledger.InstrumentCash, ReceivedOn: mar1,
		})
		payment = paid.Payment
		return err
	}); err != nil {
		t.Fatal(err)
	}

	if err := f.tx(t, func(tx pgx.Tx) error {
		reversed, err := f.svc.ReversePayment(ctx, tx, f.tenantID, billing.ReversePaymentInput{
			PaymentID: payment.ID, InvoiceID: &issued.ID, Reason: "entered on the wrong invoice",
		})
		if err != nil {
			return err
		}
		if reversed.Invoice.PaidMinor != 0 || reversed.Invoice.Status != billing.InvoiceIssued {
			t.Errorf("after reversal: paid %d, status %s; want 0, issued",
				reversed.Invoice.PaidMinor, reversed.Invoice.Status)
		}
		if reversed.Payment.ReversedBy == nil {
			t.Error("the reversed payment does not name its reversal")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// The whole 500.00 is owed again, and can be paid.
	if err := f.tx(t, func(tx pgx.Tx) error {
		result, err := f.svc.RecordPayment(ctx, tx, f.tenantID, billing.RecordPaymentInput{
			InvoiceID: issued.ID, Amount: eur(50000), Instrument: ledger.InstrumentBankTransfer, ReceivedOn: mar1,
		})
		if err != nil {
			return err
		}
		if result.Invoice.Status != billing.InvoiceSettled || result.Invoice.PaidMinor != 50000 {
			t.Errorf("after paying in full: status %s, paid %d", result.Invoice.Status, result.Invoice.PaidMinor)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// The ledger agrees: cash in, cash out, and the receivable is whole again
	// until the real payment.
	if err := f.tx(t, func(tx pgx.Tx) error {
		tb, err := f.ledger.TrialBalance(ctx, tx, mar1, "EUR")
		if err != nil {
			return err
		}
		if !tb.InBalance() {
			t.Error("the books do not balance after a reversal")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A reversal names the invoice it is made from, and twice is refused.
func TestAPaymentIsReversedOnceAndOnlyFromItsInvoice(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	clientID := f.newClient(t, "Client A")
	draft := f.packDraft(t, clientID)
	other := f.packDraft(t, clientID)

	var issued, otherIssued billing.Invoice
	var payment billing.Payment
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		if issued, err = f.svc.Issue(ctx, tx, f.tenantID, billing.IssueInput{InvoiceID: draft.ID, IssueDate: mar1}); err != nil {
			return err
		}
		if otherIssued, err = f.svc.Issue(ctx, tx, f.tenantID, billing.IssueInput{InvoiceID: other.ID, IssueDate: mar1}); err != nil {
			return err
		}
		paid, err := f.svc.RecordPayment(ctx, tx, f.tenantID, billing.RecordPaymentInput{
			InvoiceID: issued.ID, Amount: eur(10000), Instrument: ledger.InstrumentCash, ReceivedOn: mar1,
		})
		payment = paid.Payment
		return err
	}); err != nil {
		t.Fatal(err)
	}

	err := f.tx(t, func(tx pgx.Tx) error {
		_, err := f.svc.ReversePayment(ctx, tx, f.tenantID, billing.ReversePaymentInput{
			PaymentID: payment.ID, InvoiceID: &otherIssued.ID,
		})
		return err
	})
	if err == nil {
		t.Fatal("a payment was reversed through an invoice it was not made on")
	}

	reverse := func() error {
		return f.tx(t, func(tx pgx.Tx) error {
			_, err := f.svc.ReversePayment(ctx, tx, f.tenantID, billing.ReversePaymentInput{PaymentID: payment.ID})
			return err
		})
	}
	if err := reverse(); err != nil {
		t.Fatal(err)
	}
	if err := reverse(); err == nil {
		t.Fatal("a payment was reversed twice")
	}
}
