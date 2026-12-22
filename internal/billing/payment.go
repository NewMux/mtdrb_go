package billing

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
)

// Payment is the trainer's record that money arrived, settled off-platform.
type Payment struct {
	ID             ids.ID            `json:"id"`
	InvoiceID      ids.ID            `json:"invoice_id"`
	ClientID       ids.ID            `json:"client_id"`
	AmountMinor    int64             `json:"amount_minor"`
	Currency       string            `json:"currency"`
	Instrument     ledger.Instrument `json:"instrument"`
	ReceivedOn     time.Time         `json:"received_on"`
	Reference      string            `json:"reference"`
	Notes          string            `json:"notes"`
	JournalEntryID *ids.ID           `json:"journal_entry_id,omitempty"`
	ReversedBy     *ids.ID           `json:"reversed_by,omitempty"`
	ReversesID     *ids.ID           `json:"reverses_id,omitempty"`
	ServerSeq      int64             `json:"server_seq"`
}

// RecordPaymentInput describes money received against an invoice.
type RecordPaymentInput struct {
	// ID is the payment id the device minted, when it supplied one. Keeping
	// it makes the payment itself the unit of idempotency: the same payment
	// arriving twice, under any request or operation id, is recorded once.
	ID         *ids.ID
	InvoiceID  ids.ID
	Amount     money.Money
	Instrument ledger.Instrument
	ReceivedOn time.Time
	Reference  string
	Notes      string
	RecordedBy *ids.ID
}

// PaymentResult reports the payment and what it did to the invoice.
type PaymentResult struct {
	Payment Payment `json:"payment"`
	Invoice Invoice `json:"invoice"`
}

// RecordPayment records a settlement and posts it to the ledger.
//
//	DR Cash | Bank | Digital Wallet   by instrument
//	CR Accounts Receivable            the debt shrinks
//
// Revenue is deliberately untouched. Receiving money for a prepaid pack moves
// it between assets; it does not earn it. That happens session by session.
func (s *Service) RecordPayment(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in RecordPaymentInput) (PaymentResult, error) {
	if !in.Instrument.Valid() {
		return PaymentResult{}, errs.Invalid(errs.CodeValidation,
			"unknown payment instrument %q", in.Instrument).
			WithField("instrument", "must be cash, bank_transfer, cheque or digital_wallet")
	}
	if in.Amount.Minor <= 0 {
		return PaymentResult{}, errs.Invalid(errs.CodeValidation, "a payment must be a positive amount").
			WithField("amount_minor", "must be greater than zero")
	}

	paymentID := db.ResolveID(in.ID)

	// Lock the invoice so two devices syncing the same payment serialise
	// rather than both seeing an unpaid balance.
	var status string
	var totalMinor, paidMinor int64
	var currency string
	var clientID ids.ID
	err := tx.QueryRow(ctx, `
		SELECT i.status::text, i.total_minor, i.currency, i.client_id,
		       `+paidSum+`
		  FROM invoices i
		 WHERE i.id = $1 AND i.deleted_at IS NULL
		 FOR UPDATE OF i`, in.InvoiceID,
	).Scan(&status, &totalMinor, &currency, &clientID, &paidMinor)
	if err != nil {
		if db.IsNoRows(err) {
			return PaymentResult{}, errs.NotFound("invoice")
		}
		return PaymentResult{}, errs.Internal(err, "load invoice for payment")
	}

	// A payment this device already recorded is answered, not refused: by
	// now it may well have settled the invoice, and "an invoice that is
	// settled cannot take a payment" would tell the trainer their own cash
	// was rejected. Checked after the invoice lock, so a concurrent replay
	// waits for the first and then finds it.
	if in.ID != nil {
		existing, found, err := s.existingPayment(ctx, tx, paymentID, in.InvoiceID)
		if err != nil {
			return PaymentResult{}, err
		}
		if found {
			invoice, err := s.GetInvoice(ctx, tx, in.InvoiceID)
			if err != nil {
				return PaymentResult{}, err
			}
			return PaymentResult{Payment: existing, Invoice: invoice}, nil
		}
	}

	if InvoiceStatus(status) != InvoiceIssued && InvoiceStatus(status) != InvoicePartiallyPaid {
		return PaymentResult{}, errs.Conflict(errs.CodeInvoiceNotPayable,
			"an invoice that is %s cannot take a payment", status).
			WithMeta("status", status)
	}
	if in.Amount.Currency != currency {
		return PaymentResult{}, errs.Invalid(errs.CodeValidation,
			"payment is in %s but the invoice is in %s", in.Amount.Currency, currency)
	}

	outstanding := totalMinor - paidMinor
	if in.Amount.Minor > outstanding {
		// Refused rather than absorbed. A negative receivable is not a real
		// position, and money received beyond an invoice is a new prepaid
		// pack, not an overpaid bill.
		return PaymentResult{}, errs.Unprocessable(errs.CodeOverpayment,
			"this payment of %s exceeds the %s still outstanding",
			in.Amount, money.New(outstanding, currency)).
			WithMeta("outstanding_minor", outstanding).
			WithMeta("amount_minor", in.Amount.Minor)
	}

	receivedOn := in.ReceivedOn
	if receivedOn.IsZero() {
		receivedOn = s.clock.Now()
	}
	receivedOn = truncateToDay(receivedOn)

	posted, err := s.ledger.PostPayment(ctx, tx, paymentID, in.Amount, in.Instrument,
		receivedOn, "payment received", in.RecordedBy)
	if err != nil {
		return PaymentResult{}, err
	}

	payment := Payment{
		ID: paymentID, InvoiceID: in.InvoiceID, ClientID: clientID,
		AmountMinor: in.Amount.Minor, Currency: currency, Instrument: in.Instrument,
		ReceivedOn: receivedOn, Reference: strings.TrimSpace(in.Reference),
		Notes: strings.TrimSpace(in.Notes), JournalEntryID: &posted.ID,
	}

	// The words come back as stored: for an erased client that is none, and
	// this answer is kept for replays.
	if err := tx.QueryRow(ctx, `
		INSERT INTO payments
			(id, tenant_id, invoice_id, client_id, amount_minor, currency, instrument,
			 received_on, reference, notes, journal_entry_id, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7::payment_instrument, $8, $9, $10, $11, $12)
		RETURNING reference, notes, server_seq`,
		payment.ID, tenantID, payment.InvoiceID, payment.ClientID, payment.AmountMinor,
		payment.Currency, string(payment.Instrument), payment.ReceivedOn, payment.Reference,
		payment.Notes, posted.ID, in.RecordedBy,
	).Scan(&payment.Reference, &payment.Notes, &payment.ServerSeq); err != nil {
		if db.IsUniqueViolation(err, "payments_pkey") {
			// Not visible above, so it is another practice's row.
			return PaymentResult{}, db.ErrIDTakenElsewhere("payment")
		}
		return PaymentResult{}, errs.Internal(err, "record payment")
	}

	// The status follows the arithmetic rather than being set by the caller,
	// so a partially paid invoice cannot be marked settled by mistake.
	nowPaid := paidMinor + in.Amount.Minor
	newStatus := InvoicePartiallyPaid
	if nowPaid >= totalMinor {
		newStatus = InvoiceSettled
	}
	if _, err := tx.Exec(ctx, `
		UPDATE invoices
		   SET status = $2::invoice_status,
		       settled_at = CASE WHEN $2 = 'settled' THEN now() ELSE settled_at END
		 WHERE id = $1`, in.InvoiceID, string(newStatus)); err != nil {
		return PaymentResult{}, errs.Internal(err, "update invoice status")
	}

	invoice, err := s.GetInvoice(ctx, tx, in.InvoiceID)
	if err != nil {
		return PaymentResult{}, err
	}
	return PaymentResult{Payment: payment, Invoice: invoice}, nil
}

// ReversePaymentInput names a payment entered in error.
type ReversePaymentInput struct {
	PaymentID ids.ID
	// InvoiceID, when given, is the invoice the caller is looking at; a
	// payment on any other invoice is not found from there.
	InvoiceID *ids.ID
	// ID is the device-minted id for the compensating row, so a reversal
	// queued offline is the same reversal however often it is sent.
	ID     *ids.ID
	Reason string
	By     *ids.ID
}

// ReversePayment records a compensating payment for one entered in error.
//
// The original row is left alone apart from its reversed_by link — payments
// are append-only, like journal entries — so the trail shows a mistake and its
// correction rather than quietly showing neither. Neither row counts as money
// received from then on (see paidSum).
func (s *Service) ReversePayment(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in ReversePaymentInput) (PaymentResult, error) {
	reason := strings.TrimSpace(in.Reason)
	var original Payment
	var instrument string
	err := tx.QueryRow(ctx, `
		SELECT id, invoice_id, client_id, amount_minor, currency, instrument::text,
		       received_on, reference, notes, journal_entry_id, reversed_by, reverses_id, server_seq
		  FROM payments WHERE id = $1 FOR UPDATE`, in.PaymentID,
	).Scan(&original.ID, &original.InvoiceID, &original.ClientID, &original.AmountMinor,
		&original.Currency, &instrument, &original.ReceivedOn, &original.Reference, &original.Notes,
		&original.JournalEntryID, &original.ReversedBy, &original.ReversesID, &original.ServerSeq)
	if err != nil {
		if db.IsNoRows(err) {
			return PaymentResult{}, errs.NotFound("payment")
		}
		return PaymentResult{}, errs.Internal(err, "load payment")
	}
	if in.InvoiceID != nil && *in.InvoiceID != original.InvoiceID {
		return PaymentResult{}, errs.NotFound("payment")
	}
	original.Instrument = ledger.Instrument(instrument)
	if original.ReversesID != nil {
		return PaymentResult{}, errs.Conflict(errs.CodeInvalidTransition,
			"this is itself a reversal; record the payment again instead")
	}
	if original.ReversedBy != nil {
		// The same reversal arriving again is the reversal already made.
		if in.ID != nil && *in.ID == *original.ReversedBy {
			invoice, err := s.GetInvoice(ctx, tx, original.InvoiceID)
			if err != nil {
				return PaymentResult{}, err
			}
			return PaymentResult{Payment: original, Invoice: invoice}, nil
		}
		return PaymentResult{}, errs.Conflict(errs.CodeInvalidTransition,
			"this payment has already been reversed")
	}

	// Lock the invoice as RecordPayment does, so a payment and a reversal
	// syncing together agree on what is owed.
	var invoiceStatus string
	if err := tx.QueryRow(ctx, `SELECT status::text FROM invoices WHERE id = $1 FOR UPDATE`,
		original.InvoiceID).Scan(&invoiceStatus); err != nil {
		return PaymentResult{}, errs.Internal(err, "lock invoice for reversal")
	}
	if InvoiceStatus(invoiceStatus) == InvoiceVoid {
		return PaymentResult{}, errs.Conflict(errs.CodeInvalidTransition,
			"a payment on a void invoice cannot be reversed")
	}

	memo := "payment reversed"
	if reason != "" {
		memo += ": " + reason
	}
	if original.JournalEntryID != nil {
		if _, err := s.ledger.Reverse(ctx, tx, *original.JournalEntryID, memo, in.By); err != nil {
			return PaymentResult{}, err
		}
	}

	// The compensating row carries a negative-equivalent meaning through
	// reverses_id rather than a negative amount, because the amount column is
	// constrained positive and a negative payment is not a thing that happened.
	reversalID := db.ResolveID(in.ID)
	if _, err := tx.Exec(ctx, `
		INSERT INTO payments
			(id, tenant_id, invoice_id, client_id, amount_minor, currency, instrument,
			 received_on, reference, notes, reverses_id, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7::payment_instrument, $8, '', $9, $10, $11)`,
		reversalID, tenantID, original.InvoiceID, original.ClientID, original.AmountMinor,
		original.Currency, instrument, truncateToDay(s.clock.Now()), reason, original.ID, in.By,
	); err != nil {
		if db.IsUniqueViolation(err, "payments_pkey") {
			return PaymentResult{}, db.ErrIDTakenElsewhere("payment")
		}
		return PaymentResult{}, errs.Internal(err, "record reversing payment")
	}

	// Setting reversed_by moves the original's server_seq, so every device
	// pulls it again and stops counting it.
	if err := tx.QueryRow(ctx,
		`UPDATE payments SET reversed_by = $2 WHERE id = $1 RETURNING server_seq`,
		original.ID, reversalID).Scan(&original.ServerSeq); err != nil {
		return PaymentResult{}, errs.Internal(err, "link payment reversal")
	}
	original.ReversedBy = &reversalID

	// Recompute the invoice's standing from what remains unreversed.
	if err := s.recomputeInvoiceStatus(ctx, tx, original.InvoiceID); err != nil {
		return PaymentResult{}, err
	}

	invoice, err := s.GetInvoice(ctx, tx, original.InvoiceID)
	if err != nil {
		return PaymentResult{}, err
	}
	return PaymentResult{Payment: original, Invoice: invoice}, nil
}

// existingPayment reads a payment by id, for recognising a replay. A payment
// with that id on a different invoice is the device reusing an id, which is
// refused rather than answered with somebody else's payment.
func (s *Service) existingPayment(ctx context.Context, tx pgx.Tx, id, invoiceID ids.ID) (Payment, bool, error) {
	var p Payment
	var instrument string
	err := tx.QueryRow(ctx, `
		SELECT id, invoice_id, client_id, amount_minor, currency, instrument::text,
		       received_on, reference, notes, journal_entry_id, reversed_by, reverses_id, server_seq
		  FROM payments WHERE id = $1`, id,
	).Scan(&p.ID, &p.InvoiceID, &p.ClientID, &p.AmountMinor, &p.Currency, &instrument,
		&p.ReceivedOn, &p.Reference, &p.Notes, &p.JournalEntryID, &p.ReversedBy, &p.ReversesID, &p.ServerSeq)
	if err != nil {
		if db.IsNoRows(err) {
			return Payment{}, false, nil
		}
		return Payment{}, false, errs.Internal(err, "look up payment")
	}
	if p.InvoiceID != invoiceID {
		return Payment{}, false, db.ErrIDTakenElsewhere("payment")
	}
	p.Instrument = ledger.Instrument(instrument)
	return p, true, nil
}

// paidSum is the money an invoice has actually received: every payment that
// is neither a reversal nor reversed. A reversal row carries a positive
// amount (a negative payment is not a thing that happened), so summing every
// row would count a payment entered in error, and its correction, as two
// payments received.
const paidSum = `coalesce((SELECT sum(p.amount_minor) FROM payments p
		                  WHERE p.invoice_id = i.id
		                    AND p.reverses_id IS NULL AND p.reversed_by IS NULL), 0)`

// recomputeInvoiceStatus derives status from payments actually standing.
func (s *Service) recomputeInvoiceStatus(ctx context.Context, tx pgx.Tx, invoiceID ids.ID) error {
	if _, err := tx.Exec(ctx, `
		UPDATE invoices i
		   SET status = CASE
		         WHEN paid.total >= i.total_minor THEN 'settled'::invoice_status
		         WHEN paid.total > 0 THEN 'partially_paid'::invoice_status
		         ELSE 'issued'::invoice_status END,
		       settled_at = CASE WHEN paid.total >= i.total_minor THEN coalesce(i.settled_at, now()) ELSE NULL END
		  FROM (SELECT `+paidSum+` AS total FROM invoices i WHERE i.id = $1) paid
		 WHERE i.id = $1 AND i.status <> 'void'`, invoiceID); err != nil {
		return errs.Internal(err, "recompute invoice status")
	}
	return nil
}

// PaymentsFor lists the payments recorded against an invoice.
func (s *Service) PaymentsFor(ctx context.Context, tx pgx.Tx, invoiceID ids.ID) ([]Payment, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, invoice_id, client_id, amount_minor, currency, instrument::text,
		       received_on, reference, notes, journal_entry_id, reversed_by, reverses_id, server_seq
		  FROM payments WHERE invoice_id = $1 ORDER BY received_on, created_at`, invoiceID)
	if err != nil {
		return nil, errs.Internal(err, "list payments")
	}
	defer rows.Close()

	var out []Payment
	for rows.Next() {
		var p Payment
		var instrument string
		if err := rows.Scan(&p.ID, &p.InvoiceID, &p.ClientID, &p.AmountMinor, &p.Currency,
			&instrument, &p.ReceivedOn, &p.Reference, &p.Notes, &p.JournalEntryID,
			&p.ReversedBy, &p.ReversesID, &p.ServerSeq); err != nil {
			return nil, errs.Internal(err, "scan payment")
		}
		p.Instrument = ledger.Instrument(instrument)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read payments")
	}
	return out, nil
}

// AgingBucket is one band of the receivables report.
type AgingBucket struct {
	Label        string `json:"label"`
	FromDays     int    `json:"from_days"`
	ToDays       int    `json:"to_days,omitempty"`
	AmountMinor  int64  `json:"amount_minor"`
	InvoiceCount int    `json:"invoice_count"`
}

// Receivables is the PRD's outstanding-receivables report.
type Receivables struct {
	Currency         string        `json:"currency"`
	TotalMinor       int64         `json:"total_minor"`
	OverdueMinor     int64         `json:"overdue_minor"`
	NotYetDueMinor   int64         `json:"not_yet_due_minor"`
	Buckets          []AgingBucket `json:"buckets"`
	OutstandingCount int           `json:"outstanding_count"`
}

// ReceivableInvoice is one unpaid invoice, as the detailed report lists it.
type ReceivableInvoice struct {
	InvoiceID    ids.ID      `json:"invoice_id"`
	Number       string      `json:"number"`
	ClientID     ids.ID      `json:"client_id"`
	ClientName   string      `json:"client_name"`
	IssueDate    *dates.Date `json:"issue_date"`
	DueDate      *dates.Date `json:"due_date"`
	TotalMinor   int64       `json:"total_minor"`
	BalanceMinor int64       `json:"balance_minor"`
	// DaysOverdue is zero for an invoice not yet due, or with no due date.
	DaysOverdue int `json:"days_overdue"`
}

// ReceivableClient is what one client owes across their invoices.
type ReceivableClient struct {
	ClientID     ids.ID `json:"client_id"`
	ClientName   string `json:"client_name"`
	BalanceMinor int64  `json:"balance_minor"`
	OverdueMinor int64  `json:"overdue_minor"`
	InvoiceCount int    `json:"invoice_count"`
	// OldestDaysOverdue is how late their latest-running invoice is.
	OldestDaysOverdue int `json:"oldest_days_overdue"`
}

// ReceivablesDetail is the ageing report with the invoices and clients
// behind its totals.
type ReceivablesDetail struct {
	Receivables
	Invoices []ReceivableInvoice `json:"invoices"`
	Clients  []ReceivableClient  `json:"clients"`
}

// ReceivablesReport totals what is owed, in the PRD's ageing bands.
func (s *Service) ReceivablesReport(ctx context.Context, tx pgx.Tx, currency string) (Receivables, error) {
	detail, err := s.ReceivablesDetail(ctx, tx, currency)
	return detail.Receivables, err
}

// ReceivablesDetail lists what is owed, most overdue first, and totals it in
// the PRD's ageing bands.
//
// Computed from invoices and their payments rather than from a stored balance,
// so it cannot drift, and bucketed by how overdue each invoice is today rather
// than by a flag some job set overnight. "Today" is the practice's: at 01:00
// in Dubai it is still yesterday in UTC, and an invoice due yesterday is late.
func (s *Service) ReceivablesDetail(ctx context.Context, tx pgx.Tx, currency string) (ReceivablesDetail, error) {
	today, err := s.practiceToday(ctx, tx)
	if err != nil {
		return ReceivablesDetail{}, err
	}

	rows, err := tx.Query(ctx, `
		SELECT i.id, coalesce(i.number, ''), i.client_id, c.full_name, i.issue_date, i.due_date,
		       i.total_minor, i.total_minor - `+paidSum+` AS balance
		  FROM invoices i
		  JOIN clients c ON c.id = i.client_id
		 WHERE i.deleted_at IS NULL AND i.status IN ('issued', 'partially_paid')
		 ORDER BY i.due_date NULLS LAST, i.number`)
	if err != nil {
		return ReceivablesDetail{}, errs.Internal(err, "compute receivables")
	}
	defer rows.Close()

	report := ReceivablesDetail{
		Receivables: Receivables{
			Currency: currency,
			Buckets: []AgingBucket{
				{Label: "1-30 days", FromDays: 1, ToDays: 30},
				{Label: "31-60 days", FromDays: 31, ToDays: 60},
				{Label: "60+ days", FromDays: 61},
			},
		},
		Invoices: []ReceivableInvoice{},
		Clients:  []ReceivableClient{},
	}
	byClient := map[ids.ID]int{}

	for rows.Next() {
		var inv ReceivableInvoice
		var issued, due *time.Time
		if err := rows.Scan(&inv.InvoiceID, &inv.Number, &inv.ClientID, &inv.ClientName,
			&issued, &due, &inv.TotalMinor, &inv.BalanceMinor); err != nil {
			return ReceivablesDetail{}, errs.Internal(err, "scan receivable")
		}
		balance := inv.BalanceMinor
		if balance <= 0 {
			continue
		}
		inv.IssueDate, inv.DueDate = dates.Ptr(issued), dates.Ptr(due)
		report.TotalMinor += balance
		report.OutstandingCount++

		at, seen := byClient[inv.ClientID]
		if !seen {
			at = len(report.Clients)
			byClient[inv.ClientID] = at
			report.Clients = append(report.Clients, ReceivableClient{ClientID: inv.ClientID, ClientName: inv.ClientName})
		}
		client := &report.Clients[at]
		client.BalanceMinor += balance
		client.InvoiceCount++

		if due == nil || !due.Before(today) {
			report.NotYetDueMinor += balance
			report.Invoices = append(report.Invoices, inv)
			continue
		}
		report.OverdueMinor += balance
		client.OverdueMinor += balance

		days := int(today.Sub(*due).Hours() / 24)
		inv.DaysOverdue = days
		client.OldestDaysOverdue = max(client.OldestDaysOverdue, days)
		report.Invoices = append(report.Invoices, inv)

		bucket := 2
		switch {
		case days <= 30:
			bucket = 0
		case days <= 60:
			bucket = 1
		}
		report.Buckets[bucket].AmountMinor += balance
		report.Buckets[bucket].InvoiceCount++
	}
	if err := rows.Err(); err != nil {
		return ReceivablesDetail{}, errs.Internal(err, "read receivables")
	}

	// Whoever owes most first; the invoices are already most overdue first.
	sort.SliceStable(report.Clients, func(i, j int) bool {
		return report.Clients[i].BalanceMinor > report.Clients[j].BalanceMinor
	})
	return report, nil
}

// practiceToday is today's date in the practice's own zone, as UTC midnight.
// An unreadable stored zone falls back to UTC rather than losing the report.
func (s *Service) practiceToday(ctx context.Context, tx pgx.Tx) (time.Time, error) {
	var zone string
	if err := tx.QueryRow(ctx,
		`SELECT timezone FROM tenants WHERE id = current_tenant_id()`).Scan(&zone); err != nil {
		return time.Time{}, errs.Internal(err, "load practice timezone")
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.UTC
	}
	return truncateToDay(s.clock.Now().In(loc)), nil
}
