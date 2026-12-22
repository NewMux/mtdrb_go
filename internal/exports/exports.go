package exports

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
	"github.com/NewMux/mtdrb_go/internal/reports"
)

// writer builds one export. It runs inside the caller's tenant-bound
// transaction, so row-level security decides whose rows it can see.
type writer func(ctx context.Context, tx pgx.Tx, practice reports.Practice, p reports.Period) ([]byte, error)

// kinds is every export there is, by file name.
var kinds = map[string]writer{
	"journal":  journal,
	"invoices": invoices,
	"payments": payments,
	"expenses": expenses,
	"sessions": sessions,
}

// collect runs a query and hands each row to write.
func collect(ctx context.Context, tx pgx.Tx, what string, s *sheet, sql string, args []any, write func(pgx.Rows) error) ([]byte, error) {
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, errs.Internal(err, "export %s", what)
	}
	defer rows.Close()
	for rows.Next() {
		if err := write(rows); err != nil {
			return nil, errs.Internal(err, "scan %s for export", what)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read %s for export", what)
	}
	out, err := s.bytes()
	if err != nil {
		return nil, errs.Internal(err, "write %s export", what)
	}
	return out, nil
}

// journal is every line of every entry: the whole of the books, and the file
// an accountant asks for.
func journal(ctx context.Context, tx pgx.Tx, _ reports.Practice, p reports.Period) ([]byte, error) {
	s := newSheet("entry_date", "entry_id", "memo", "source", "account_code", "account_name",
		"debit", "credit", "currency", "debit_minor", "credit_minor", "reverses_entry_id")
	return collect(ctx, tx, "journal", s, `
		SELECT e.entry_date, e.id::text, e.memo, e.source_type::text, a.code, a.name,
		       l.debit_minor, l.credit_minor, e.currency, coalesce(e.reverses_id::text, '')
		  FROM journal_entries e
		  JOIN journal_lines l ON l.entry_id = e.id
		  JOIN accounts a ON a.id = l.account_id
		 WHERE e.entry_date >= $1 AND e.entry_date <= $2
		 ORDER BY e.entry_date, e.created_at, e.id, l.debit_minor DESC, a.code`,
		[]any{p.From, p.To}, func(rows pgx.Rows) error {
			var on time.Time
			var id, memo, source, code, name, currency, reverses string
			var debit, credit int64
			if err := rows.Scan(&on, &id, &memo, &source, &code, &name, &debit, &credit, &currency, &reverses); err != nil {
				return err
			}
			s.row(date(&on), id, text(memo), source, code, text(name),
				amount(debit, currency), amount(credit, currency), currency, whole(debit), whole(credit), reverses)
			return nil
		})
}

// invoices is every invoice issued in the period, void ones included: a gap
// in the numbering is the first thing a tax inspector asks about. A draft has
// no number and is not a document yet.
func invoices(ctx context.Context, tx pgx.Tx, practice reports.Practice, p reports.Period) ([]byte, error) {
	s := newSheet("number", "client", "issue_date", "due_date", "status", "currency",
		"total", "paid", "balance", "total_minor", "paid_minor", "balance_minor", "voided_on",
		// After the columns that were already there, so a spreadsheet built on
		// the old ones still lines up. Empty where no VAT was recorded.
		"net", "vat", "vat_rate_percent", "vat_number", "net_minor", "vat_minor")
	return collect(ctx, tx, "invoices", s, `
		SELECT coalesce(i.number, ''), c.full_name, i.issue_date, i.due_date, i.status::text, i.currency,
		       i.total_minor, coalesce(paid.total, 0), i.voided_at,
		       i.net_minor, i.vat_minor, i.vat_rate_bp, coalesce(i.vat_number, '')
		  FROM invoices i
		  JOIN clients c ON c.id = i.client_id
		  LEFT JOIN LATERAL (
		       SELECT sum(p.amount_minor)::bigint AS total FROM payments p
		        WHERE p.invoice_id = i.id AND p.reverses_id IS NULL AND p.reversed_by IS NULL) paid ON true
		 WHERE i.deleted_at IS NULL AND i.number IS NOT NULL
		   AND i.issue_date >= $1 AND i.issue_date <= $2
		 ORDER BY i.issue_date, i.number`,
		[]any{p.From, p.To}, func(rows pgx.Rows) error {
			var number, client, status, currency string
			var issued, due, voided *time.Time
			var total, paid int64
			var net, vat *int64
			var rate *int
			var vatNumber string
			if err := rows.Scan(&number, &client, &issued, &due, &status, &currency, &total, &paid, &voided,
				&net, &vat, &rate, &vatNumber); err != nil {
				return err
			}
			// A moment, not a date: the day it was in the practice's own zone.
			if voided != nil {
				*voided = voided.In(practice.Location)
			}
			balance := total - paid
			if status == "void" {
				balance = 0 // nobody owes a void invoice
			}
			netText, vatText, rateText, netWhole, vatWhole := "", "", "", "", ""
			if net != nil && vat != nil && rate != nil {
				netText, vatText = amount(*net, currency), amount(*vat, currency)
				netWhole, vatWhole = whole(*net), whole(*vat)
				rateText = money.Percent(*rate)
			}
			s.row(text(number), text(client), date(issued), date(due), status, currency,
				amount(total, currency), amount(paid, currency), amount(balance, currency),
				whole(total), whole(paid), whole(balance), date(voided),
				netText, vatText, rateText, text(vatNumber), netWhole, vatWhole)
			return nil
		})
}

// payments is money in. A reversal is dated as the payment it reverses, as
// the ledger dates it, so the column adds up to the cash report.
func payments(ctx context.Context, tx pgx.Tx, _ reports.Practice, p reports.Period) ([]byte, error) {
	s := newSheet("received_on", "type", "client", "invoice", "instrument", "reference",
		"amount", "currency", "amount_minor", "payment_id")
	return collect(ctx, tx, "payments", s, `
		SELECT coalesce(o.received_on, p.received_on) AS booked_on,
		       CASE WHEN p.reverses_id IS NULL THEN 'payment' ELSE 'reversal' END,
		       c.full_name, coalesce(i.number, ''), p.instrument::text, p.reference,
		       CASE WHEN p.reverses_id IS NULL THEN p.amount_minor ELSE -p.amount_minor END,
		       p.currency, p.id::text
		  FROM payments p
		  JOIN clients c ON c.id = p.client_id
		  JOIN invoices i ON i.id = p.invoice_id
		  LEFT JOIN payments o ON o.id = p.reverses_id
		 WHERE coalesce(o.received_on, p.received_on) BETWEEN $1 AND $2
		 ORDER BY booked_on, p.created_at, p.id`,
		[]any{p.From, p.To}, func(rows pgx.Rows) error {
			var on time.Time
			var kind, client, number, instrument, reference, currency, id string
			var minor int64
			if err := rows.Scan(&on, &kind, &client, &number, &instrument, &reference, &minor, &currency, &id); err != nil {
				return err
			}
			s.row(date(&on), kind, text(client), text(number), instrument, text(reference),
				amount(minor, currency), currency, whole(minor), id)
			return nil
		})
}

// expenses is money out, a void as its own negative row.
func expenses(ctx context.Context, tx pgx.Tx, _ reports.Practice, p reports.Period) ([]byte, error) {
	s := newSheet("spent_on", "type", "category_code", "category", "vendor", "instrument", "notes",
		"amount", "currency", "amount_minor", "has_receipt", "expense_id")
	return collect(ctx, tx, "expenses", s, `
		SELECT x.spent_on, k.kind, a.code, a.name, x.vendor, x.instrument::text,
		       CASE WHEN k.kind = 'void' THEN x.void_reason ELSE x.notes END,
		       k.sign * x.amount_minor, x.currency, x.receipt_media_id IS NOT NULL, x.id::text
		  FROM expenses x
		  JOIN accounts a ON a.slug = x.category
		  JOIN (VALUES ('expense', 1), ('void', -1)) AS k(kind, sign)
		    ON k.kind = 'expense' OR x.voided_at IS NOT NULL
		 WHERE x.spent_on >= $1 AND x.spent_on <= $2
		 ORDER BY x.spent_on, x.created_at, x.id, k.sign DESC`,
		[]any{p.From, p.To}, func(rows pgx.Rows) error {
			var on time.Time
			var kind, code, category, vendor, instrument, notes, currency, id string
			var minor int64
			var receipt bool
			if err := rows.Scan(&on, &kind, &code, &category, &vendor, &instrument, &notes,
				&minor, &currency, &receipt, &id); err != nil {
				return err
			}
			has := "no"
			if receipt {
				has = "yes"
			}
			s.row(date(&on), kind, code, text(category), text(vendor), instrument, text(notes),
				amount(minor, currency), currency, whole(minor), has, id)
			return nil
		})
}

// sessions is one row per client per session, in the practice's own time.
// Coaching notes stay out of it: they are about the client, not the books.
func sessions(ctx context.Context, tx pgx.Tx, practice reports.Practice, p reports.Period) ([]byte, error) {
	s := newSheet("date", "start_time", "minutes", "session_type", "client", "attendance", "session_status", "credits_used")
	from := time.Date(p.From.Year(), p.From.Month(), p.From.Day(), 0, 0, 0, 0, practice.Location)
	until := time.Date(p.To.Year(), p.To.Month(), p.To.Day()+1, 0, 0, 0, 0, practice.Location)
	return collect(ctx, tx, "sessions", s, `
		SELECT s.starts_at, s.ends_at, t.name, c.full_name, sa.status::text, s.status::text, sa.credits_charged
		  FROM sessions s
		  JOIN session_attendees sa ON sa.session_id = s.id
		  JOIN clients c ON c.id = sa.client_id
		  JOIN session_types t ON t.id = s.session_type_id
		 WHERE s.starts_at >= $1 AND s.starts_at < $2
		 ORDER BY s.starts_at, s.id, c.full_name`,
		[]any{from, until}, func(rows pgx.Rows) error {
			var starts, ends time.Time
			var kind, client, attendance, status string
			var credits int64
			if err := rows.Scan(&starts, &ends, &kind, &client, &attendance, &status, &credits); err != nil {
				return err
			}
			local := starts.In(practice.Location)
			s.row(date(&local), local.Format("15:04"), whole(int64(ends.Sub(starts).Minutes())),
				text(kind), text(client), attendance, status, whole(credits))
			return nil
		})
}
