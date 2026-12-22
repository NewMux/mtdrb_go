//go:build integration

package billing_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

func on(month time.Month, day int) time.Time {
	return time.Date(2026, month, day, 0, 0, 0, 0, time.UTC)
}

// monthly is a ten-session pack on the first of every month.
func monthly(clientID ids.ID) billing.RecurringInput {
	credits, expire, due := 10, 60, 7
	id := ids.New()
	return billing.RecurringInput{
		ID: &id, ClientID: clientID, Cadence: billing.CadenceMonthly, Every: 1, StartsOn: on(3, 10), DueDays: &due,
		Lines: []billing.RecurringLine{{
			Kind: billing.LinePackage, Description: "10-session pack", Quantity: 1,
			UnitPriceMinor: 50000, PackageCredits: &credits, CreditsExpireDays: &expire,
		}},
	}
}

func (f fixture) save(t *testing.T, in billing.RecurringInput) billing.RecurringInvoice {
	t.Helper()
	var out billing.RecurringInvoice
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		out, err = f.svc.SaveRecurring(context.Background(), tx, f.tenantID, nil, in)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func (f fixture) run(t *testing.T, today time.Time, planActive bool) int {
	t.Helper()
	f.clock.T = today.Add(6 * time.Hour)
	var n int
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		n, err = f.svc.RunRecurring(context.Background(), tx, f.tenantID, today, planActive)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

func (f fixture) recurring(t *testing.T, id ids.ID) billing.RecurringInvoice {
	t.Helper()
	var out billing.RecurringInvoice
	if err := f.tx(t, func(tx pgx.Tx) error {
		var err error
		out, err = f.svc.GetRecurring(context.Background(), tx, id)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

type madeInvoice struct {
	Status, Number string
	Due            *time.Time
	Issued         *time.Time
}

func (f fixture) made(t *testing.T, id ids.ID) []madeInvoice {
	t.Helper()
	var out []madeInvoice
	if err := f.tx(t, func(tx pgx.Tx) error {
		rows, err := tx.Query(context.Background(), `
			SELECT status::text, coalesce(number, ''), due_date, issue_date
			  FROM invoices WHERE recurring_invoice_id = $1 ORDER BY number NULLS LAST, created_at, id`, id)
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, pgx.RowToStructByPos[madeInvoice])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestARepeatingInvoiceIsDraftedOnItsDayAndOnlyOnce(t *testing.T) {
	f := setup(t)
	r := f.save(t, monthly(f.newClient(t, "Dana Rivers")))
	if r.NextRunOn == nil || r.NextRunOn.String() != "2026-03-10" || r.TotalMinor != 50000 {
		t.Fatalf("saved as %+v", r)
	}
	if n := f.run(t, on(3, 9), true); n != 0 {
		t.Fatalf("made %d the day before", n)
	}
	if n := f.run(t, on(3, 10), true); n != 1 {
		t.Fatalf("made %d on the day", n)
	}
	if n := f.run(t, on(3, 10), true); n != 0 {
		t.Fatalf("a second run made %d more", n)
	}
	got := f.made(t, r.ID)
	if len(got) != 1 || got[0].Status != "draft" || got[0].Due == nil || !got[0].Due.Equal(on(3, 17)) {
		t.Fatalf("made %+v, want one draft due in a week", got)
	}
	if after := f.recurring(t, r.ID); after.NextRunOn.String() != "2026-04-10" || after.LastRunOn.String() != "2026-03-10" {
		t.Fatalf("moved on to %v, last %v", after.NextRunOn, after.LastRunOn)
	}
}

func TestARepeatingInvoiceCanIssueItself(t *testing.T) {
	f := setup(t)
	client := f.newClient(t, "Dana Rivers")
	in := monthly(client)
	in.AutoIssue = true
	ends := on(5, 20)
	in.EndsOn = &ends
	r := f.save(t, in)

	// The worker was off from March to the middle of May: each month was
	// coached, so each is billed, and the numbers follow one another.
	if n := f.run(t, on(5, 12), true); n != 3 {
		t.Fatalf("made %d, want March, April and May", n)
	}
	for i, inv := range f.made(t, r.ID) {
		if want := []string{"INV-2026-0001", "INV-2026-0002", "INV-2026-0003"}[i]; inv.Status != "issued" || inv.Number != want || !inv.Issued.Equal(on(5, 12)) {
			t.Errorf("invoice %d = %+v, want %s issued", i, inv, want)
		}
	}
	if after := f.recurring(t, r.ID); after.NextRunOn != nil || after.Problem != nil {
		t.Errorf("should have ended cleanly: %+v", after)
	}
	if err := f.tx(t, func(tx pgx.Tx) error {
		b, err := f.svc.BalanceFor(context.Background(), tx, client)
		if err == nil && b.Remaining != 30 {
			t.Errorf("credits = %d, want 30", b.Remaining)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// What cannot be issued waits as a draft, and takes nothing else with it.
func TestAnInvoiceThatCannotBeIssuedWaitsAsADraft(t *testing.T) {
	f := setup(t)
	method := f.addBankMethod(t)
	in := monthly(f.newClient(t, "Dana Rivers"))
	in.AutoIssue, in.PaymentMethodID = true, &method
	r := f.save(t, in)
	fine := monthly(f.newClient(t, "Leo Ortiz"))
	fine.AutoIssue = true
	other := f.save(t, fine)
	if err := f.tx(t, func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE payment_methods SET archived_at = now() WHERE id = $1`, method)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	f.run(t, on(3, 10), true)
	if got := f.made(t, r.ID); len(got) != 1 || got[0].Status != "draft" {
		t.Errorf("made %+v, want a draft", got)
	}
	if p := f.recurring(t, r.ID).Problem; p == nil || *p != billing.ProblemLeftAsDraft {
		t.Errorf("problem = %v", p)
	}
	// Its number was never taken.
	if got := f.made(t, other.ID); len(got) != 1 || got[0].Number != "INV-2026-0001" {
		t.Errorf("the other one = %+v, want INV-2026-0001", got)
	}
}

func TestNobodyIsBilledForNotTraining(t *testing.T) {
	f := setup(t)
	client := f.newClient(t, "Dana Rivers")
	r := f.save(t, monthly(client))
	set := func(status string) {
		t.Helper()
		if err := f.tx(t, func(tx pgx.Tx) error {
			_, err := tx.Exec(context.Background(), `UPDATE clients SET status = $1::client_status WHERE id = $2`, status, client)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	set("paused")
	if n := f.run(t, on(3, 10), true); n != 0 {
		t.Fatalf("billed a paused client %d times", n)
	}
	after := f.recurring(t, r.ID)
	if after.PausedAt == nil || after.Problem == nil || *after.Problem != billing.ProblemClientInactive {
		t.Fatalf("should be paused and say why: %+v", after)
	}

	// Back in April: March is not made up for.
	set("active")
	f.clock.T = on(4, 20)
	if err := f.tx(t, func(tx pgx.Tx) error {
		resumed, err := f.svc.PauseRecurring(context.Background(), tx, f.tenantID, r.ID, false)
		if err == nil && (resumed.NextRunOn.String() != "2026-05-10" || resumed.Problem != nil || resumed.PausedAt != nil) {
			t.Errorf("resumed as %+v", resumed)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := f.made(t, r.ID); len(got) != 0 {
		t.Errorf("made %+v", got)
	}
}

func TestALapsedPlanLetsTheDatePassUnbilled(t *testing.T) {
	f := setup(t)
	r := f.save(t, monthly(f.newClient(t, "Dana Rivers")))
	if n := f.run(t, on(3, 10), false); n != 0 {
		t.Fatalf("made %d", n)
	}
	after := f.recurring(t, r.ID)
	if after.NextRunOn.String() != "2026-04-10" || after.LastRunOn != nil || after.Problem == nil || *after.Problem != billing.ProblemPlanLapsed {
		t.Errorf("after = %+v", after)
	}
}

func TestEditingNeverBillsTheSameDayTwice(t *testing.T) {
	f := setup(t)
	in := monthly(f.newClient(t, "Dana Rivers"))
	in.StartsOn = mar1 // today: made at once, this morning's run having been
	r := f.save(t, in)
	if got := f.made(t, r.ID); len(got) != 1 {
		t.Fatalf("starting today made %d", len(got))
	}
	// The same save again, as an outbox that lost its answer would send.
	f.save(t, in)
	in.Lines[0].UnitPriceMinor = 60000
	in.Cadence = billing.CadenceWeekly
	after := f.save(t, in)
	if got := f.made(t, r.ID); len(got) != 1 {
		t.Fatalf("editing made it %d", len(got))
	}
	if after.NextRunOn.String() != "2026-03-08" || after.TotalMinor != 60000 {
		t.Errorf("after = %+v", after)
	}
}

// Saved on a phone with no signal, sent some days on; and a start typed a
// year early, which must not bill a year.
func TestAStartInThePast(t *testing.T) {
	f := setup(t)
	f.clock.T = on(3, 10)
	in := monthly(f.newClient(t, "Dana Rivers"))
	in.StartsOn = on(3, 6)
	if got := f.made(t, f.save(t, in).ID); len(got) != 1 {
		t.Errorf("an offline save made %d", len(got))
	}
	in = monthly(f.newClient(t, "Leo Ortiz"))
	in.StartsOn = time.Date(2025, 3, 15, 0, 0, 0, 0, time.UTC)
	r := f.save(t, in)
	if got := f.made(t, r.ID); len(got) != 0 || r.NextRunOn.String() != "2026-03-15" {
		t.Errorf("last year's start made %d, next %v", len(got), r.NextRunOn)
	}
}

func TestARepeatingInvoiceThatMakesNoSenseIsRefused(t *testing.T) {
	f := setup(t)
	client := f.newClient(t, "Dana Rivers")
	for name, change := range map[string]func(*billing.RecurringInput){
		"no lines":       func(in *billing.RecurringInput) { in.Lines = nil },
		"free":           func(in *billing.RecurringInput) { in.Lines[0].UnitPriceMinor = 0 },
		"cadence":        func(in *billing.RecurringInput) { in.Cadence = "daily" },
		"every":          func(in *billing.RecurringInput) { in.Every = 13 },
		"ends too early": func(in *billing.RecurringInput) { d := on(3, 1); in.EndsOn = &d },
		"no such client": func(in *billing.RecurringInput) { in.ClientID = ids.New() },
		"too many":       func(in *billing.RecurringInput) { in.Lines[0].Quantity = 3_000_000_000 },
		"too dear":       func(in *billing.RecurringInput) { in.Lines[0].UnitPriceMinor = 1 << 62 },
		"no such method": func(in *billing.RecurringInput) { id := ids.New(); in.PaymentMethodID = &id },
	} {
		in := monthly(client)
		change(&in)
		err := f.tx(t, func(tx pgx.Tx) error {
			_, err := f.svc.SaveRecurring(context.Background(), tx, f.tenantID, nil, in)
			return err
		})
		if k := errs.KindOf(err); err == nil || k == errs.KindInternal {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A draft waits to be checked. Seven days to pay and sixty to train are counted
// from when the client is billed, however long that took.
func TestADraftThatWaitedIsStillIssuable(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	r := f.save(t, monthly(f.newClient(t, "Dana Rivers")))
	f.run(t, on(3, 10), true)
	var id ids.ID
	if err := f.tx(t, func(tx pgx.Tx) error {
		// The row's own clock is the wall's; put it where the test's is.
		return tx.QueryRow(ctx, `UPDATE invoices SET created_at = '2026-03-10 06:00Z' WHERE recurring_invoice_id = $1 RETURNING id`, r.ID).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	f.clock.T = on(3, 30).Add(9 * time.Hour)
	if err := f.tx(t, func(tx pgx.Tx) error {
		inv, err := f.svc.Issue(ctx, tx, f.tenantID, billing.IssueInput{InvoiceID: id})
		if err != nil {
			return err
		}
		if !inv.IssueDate.Equal(on(3, 30)) || !inv.DueDate.Equal(on(4, 6)) || !inv.Lines[0].CreditsExpireOn.Equal(on(5, 29)) {
			t.Errorf("issued %v, due %v, pack ends %v", inv.IssueDate, inv.DueDate, inv.Lines[0].CreditsExpireOn)
		}
		b, err := f.svc.BalanceFor(ctx, tx, inv.ClientID)
		if err == nil && (b.NextExpiry == nil || !b.NextExpiry.Equal(on(5, 29))) {
			t.Errorf("the pack itself ends %v", b.NextExpiry)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// The evening of the 1st in New York is already the 2nd in UTC.
func TestAnInvoiceIsIssuedOnThePracticesDay(t *testing.T) {
	f := setup(t)
	f.clock.T = time.Date(2026, 3, 2, 2, 0, 0, 0, time.UTC)
	draft := f.packDraft(t, f.newClient(t, "Dana Rivers"))
	if err := f.tx(t, func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `UPDATE tenants SET timezone = 'America/New_York'`); err != nil {
			return err
		}
		inv, err := f.svc.Issue(context.Background(), tx, f.tenantID, billing.IssueInput{InvoiceID: draft.ID})
		if err == nil && !inv.IssueDate.Equal(mar1) {
			t.Errorf("issued on %v", inv.IssueDate)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// "Its draft is waiting for you" is said until it is not.
func TestTheProblemGoesWithTheDraft(t *testing.T) {
	for name, settle := range map[string]func(f fixture, tx pgx.Tx, id ids.ID) error{
		"issued": func(f fixture, tx pgx.Tx, id ids.ID) error {
			_, err := f.svc.Issue(context.Background(), tx, f.tenantID, billing.IssueInput{InvoiceID: id, IssueDate: on(3, 10)})
			return err
		},
		"deleted": func(f fixture, tx pgx.Tx, id ids.ID) error { return f.svc.DeleteDraft(context.Background(), tx, id) },
	} {
		t.Run(name, func(t *testing.T) {
			f := setup(t)
			method := f.addBankMethod(t)
			in := monthly(f.newClient(t, "Dana Rivers"))
			in.AutoIssue, in.PaymentMethodID = true, &method
			r := f.save(t, in)
			var drafts []ids.ID
			if err := f.tx(t, func(tx pgx.Tx) error {
				_, err := tx.Exec(context.Background(), `UPDATE payment_methods SET archived_at = now() WHERE id = $1`, method)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			f.run(t, on(4, 10), true) // two of them, March's and April's
			for left := 2; left > 0; left-- {
				if p := f.recurring(t, r.ID).Problem; p == nil {
					t.Fatalf("%d drafts are waiting and nothing says so", left)
				}
				if err := f.tx(t, func(tx pgx.Tx) error {
					rows, err := tx.Query(context.Background(),
						`SELECT id FROM invoices WHERE recurring_invoice_id = $1 AND status = 'draft' AND deleted_at IS NULL`, r.ID)
					if err != nil {
						return err
					}
					if drafts, err = pgx.CollectRows(rows, pgx.RowTo[ids.ID]); err != nil {
						return err
					}
					if len(drafts) != left {
						t.Fatalf("%d drafts, want %d", len(drafts), left)
					}
					return settle(f, tx, drafts[0])
				}); err != nil {
					t.Fatal(err)
				}
			}
			if p := f.recurring(t, r.ID).Problem; p != nil {
				t.Errorf("still says %s", *p)
			}
		})
	}
}
