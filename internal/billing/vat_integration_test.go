//go:build integration

package billing_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

func (f fixture) register(t *testing.T, rateBP int) {
	t.Helper()
	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(),
			`UPDATE tenants SET vat_registered = true, trn = '100123456700003', vat_rate_bp = $1`, rateBP)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func (f fixture) issue(t *testing.T, id ids.ID) billing.Invoice {
	t.Helper()
	var out billing.Invoice
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		out, err = f.svc.Issue(context.Background(), tx, f.tenantID, billing.IssueInput{InvoiceID: id, IssueDate: mar1})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func (f fixture) balance(t *testing.T, slug ledger.Slug) int64 {
	t.Helper()
	var out int64
	if err := f.tx(t, func(tx pgx.Tx) error {
		m, err := f.ledger.AccountBalanceAt(context.Background(), tx, slug, mar1, "EUR")
		out = m.Minor
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// A pack and a one-off on one invoice, from a practice registered at 15%.
func TestVATIsHeldAndNeverEarned(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	client := f.newClient(t, "Client A")

	before := f.issue(t, f.packDraft(t, client).ID)
	if before.NetMinor != nil || before.VATMinor != nil || before.VATNumber != nil || before.Lines[0].VATMinor != nil {
		t.Fatalf("a practice that is not registered printed VAT: %+v", before)
	}

	f.register(t, 1500)
	credits := 10
	var draft billing.Invoice
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		draft, err = f.svc.CreateDraft(ctx, tx, f.tenantID, billing.CreateDraftInput{ClientID: client, Lines: []billing.DraftLineInput{
			{Kind: billing.LinePackage, Description: "Ten", Quantity: 1, UnitPriceMinor: 57500, PackageCredits: &credits},
			{Kind: billing.LineService, Description: "Plan", Quantity: 3, UnitPriceMinor: 333},
		}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if draft.VATMinor != nil {
		t.Error("a draft has frozen VAT; the rate can still change")
	}
	inv := f.issue(t, draft.ID)

	// 999 × 15/115 = 130.3, on the line and not on one unit of it.
	if *inv.VATMinor != 7500+130 || *inv.NetMinor != 50000+869 || *inv.VATRateBP != 1500 || *inv.VATNumber != "100123456700003" {
		t.Errorf("net %d, VAT %d", *inv.NetMinor, *inv.VATMinor)
	}
	if inv.TotalMinor != *inv.NetMinor+*inv.VATMinor || inv.TotalMinor != 58499 {
		t.Errorf("total = %d", inv.TotalMinor)
	}
	if *inv.Lines[0].NetMinor != 50000 || *inv.Lines[1].VATMinor != 130 {
		t.Errorf("lines = %+v", inv.Lines)
	}

	// The client owes all of it; the VAT is a debt, and none of it is income.
	for slug, want := range map[ledger.Slug]int64{
		ledger.SlugAccountsReceivable: 50000 + 58499, ledger.SlugVATPayable: 7630,
		ledger.SlugDeferredRevenue: 50000 + 50000, ledger.SlugTrainingRevenue: 869,
	} {
		if got := f.balance(t, slug); got != want {
			t.Errorf("%s = %d, want %d", slug, got, want)
		}
	}

	// The sessions are worth what the practice keeps of them.
	if err := f.tx(t, func(tx pgx.Tx) error {
		var unit int64
		if err := tx.QueryRow(ctx, `SELECT unit_price_minor FROM packages WHERE invoice_id = $1`, inv.ID).Scan(&unit); err != nil {
			return err
		}
		if unit != 5000 {
			t.Errorf("a session is worth %d, want 5000", unit)
		}
		pl, err := f.ledger.ProfitAndLoss(ctx, tx, mar1, mar1, "EUR")
		if pl.GrossRevenue != 869 {
			t.Errorf("revenue = %d, want the one-off without its VAT", pl.GrossRevenue)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// The client's page says all of it. A later change of rate, or leaving
	// the register, does not rewrite what was sent.
	f.register(t, 500)
	if err := f.tx(t, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE tenants SET vat_registered = false`); err != nil {
			return err
		}
		p, err := f.svc.PublicView(ctx, tx, inv.ID)
		if err != nil {
			return err
		}
		if *p.VATMinor != 7630 || *p.VATRateBP != 1500 || *p.VATNumber != "100123456700003" || *p.Lines[1].NetMinor != 869 {
			t.Errorf("the shared invoice = %+v", p)
		}
		old, err := f.svc.PublicView(ctx, tx, before.ID)
		if old.VATRateBP != nil {
			t.Error("an invoice sent before registering gained VAT")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Void: nothing is owed to anyone.
	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := f.svc.Void(ctx, tx, f.tenantID, billing.VoidInput{InvoiceID: inv.ID, Reason: "wrong client"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := f.balance(t, ledger.SlugVATPayable); got != 0 {
		t.Errorf("after voiding, VAT owed = %d", got)
	}
}

// Registered at zero is not the same as not registered: the invoice says so.
func TestZeroRatedVATIsStillPrinted(t *testing.T) {
	f := setup(t)
	f.register(t, 0)
	inv := f.issue(t, f.packDraft(t, f.newClient(t, "Client A")).ID)
	if inv.VATMinor == nil || *inv.VATMinor != 0 || *inv.NetMinor != inv.TotalMinor {
		t.Errorf("invoice = %+v", inv)
	}
	if got := f.balance(t, ledger.SlugDeferredRevenue); got != 50000 {
		t.Errorf("deferred = %d", got)
	}
}
