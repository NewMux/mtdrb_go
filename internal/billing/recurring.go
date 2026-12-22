package billing

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Cadence is how a repeating invoice is spaced.
type Cadence string

// The cadences: every so many weeks, or every so many months.
const (
	CadenceWeekly  Cadence = "weekly"
	CadenceMonthly Cadence = "monthly"
)

// RecurringProblem is why the last due date did not go as planned. The app
// has words for each.
type RecurringProblem string

const (
	// ProblemClientInactive: the client is paused, archived or removed, so
	// the arrangement was paused rather than billing someone not training.
	ProblemClientInactive RecurringProblem = "client_inactive"
	// ProblemPlanLapsed: the practice's own plan had run out, and with it
	// everything that writes to its records.
	ProblemPlanLapsed RecurringProblem = "plan_lapsed"
	// ProblemLeftAsDraft: it was to be issued and could not be, so the draft
	// is waiting for the trainer.
	ProblemLeftAsDraft RecurringProblem = "left_as_draft"
)

// RecurringLine is a line as it will be billed each time.
type RecurringLine struct {
	Kind           LineKind `json:"kind"`
	Description    string   `json:"description"`
	Quantity       int      `json:"quantity"`
	UnitPriceMinor int64    `json:"unit_price_minor"`
	PackageCredits *int     `json:"package_credits,omitempty"`
	// CreditsExpireDays counts from the day each invoice is made, and again
	// from its issue if it waited (countFromIssue): a fixed date would be
	// right once.
	CreditsExpireDays *int `json:"credits_expire_days,omitempty"`
}

// RecurringInvoice is an invoice that repeats.
type RecurringInvoice struct {
	ID         ids.ID          `json:"id"`
	ClientID   ids.ID          `json:"client_id"`
	Currency   string          `json:"currency"`
	Lines      []RecurringLine `json:"lines"`
	TotalMinor int64           `json:"total_minor"`
	Notes      string          `json:"notes"`

	Cadence  Cadence     `json:"cadence"`
	Every    int         `json:"every"`
	StartsOn dates.Date  `json:"starts_on"`
	EndsOn   *dates.Date `json:"ends_on"`
	// NextRunOn is nil when there are no more to come.
	NextRunOn *dates.Date `json:"next_run_on"`
	LastRunOn *dates.Date `json:"last_run_on"`

	AutoIssue       bool              `json:"auto_issue"`
	DueDays         *int              `json:"due_days"`
	PaymentMethodID *ids.ID           `json:"payment_method_id"`
	PausedAt        *time.Time        `json:"paused_at"`
	Problem         *RecurringProblem `json:"problem"`

	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	ServerSeq int64     `json:"server_seq"`
}

// RecurringInput is a repeating invoice as saved, whole.
type RecurringInput struct {
	ID              *ids.ID
	ClientID        ids.ID
	Lines           []RecurringLine
	Notes           string
	Cadence         Cadence
	Every           int
	StartsOn        time.Time
	EndsOn          *time.Time
	AutoIssue       bool
	DueDays         *int
	PaymentMethodID *ids.ID
}

// startGrace is how far back a first invoice may be dated and still be made.
// An arrangement saved on a phone with no signal starts a few days before the
// server hears of it, and that first invoice is still owed; one dated last
// year is a typo, and must not bill a year at once.
const startGrace = 7

// occurrence is the nth date of a schedule. A monthly one on the 31st falls on
// the last day of a shorter month and goes back to the 31st after it, which is
// why each is counted from the start and not from the one before.
func occurrence(start time.Time, c Cadence, every, n int) time.Time {
	if c == CadenceWeekly {
		return start.AddDate(0, 0, 7*every*n)
	}
	first := time.Date(start.Year(), start.Month()+time.Month(every*n), 1, 0, 0, 0, 0, time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	return first.AddDate(0, 0, min(start.Day(), last)-1)
}

// nextFrom is the first date of a schedule on or after a day, or nil once it
// has ended.
func nextFrom(start time.Time, c Cadence, every int, ends *time.Time, day time.Time) *time.Time {
	n := 0
	if day.After(start) {
		// Start just below the answer rather than counting up from the first:
		// no interval is longer than the one divided by here.
		span := 31 * every
		if c == CadenceWeekly {
			span = 7 * every
		}
		n = max(0, int(day.Sub(start).Hours()/24)/span-1)
	}
	for ; ; n++ {
		on := occurrence(start, c, every, n)
		if on.Before(day) {
			continue
		}
		if ends != nil && on.After(*ends) {
			return nil
		}
		return &on
	}
}

// The most a repeating invoice may hold. Nobody watches the worker, and a figure
// the invoice's own columns could not carry would stop the practice's other
// invoices from being made with it, every morning.
const (
	maxLines     = 100
	maxQuantity  = 10_000
	maxCredits   = 10_000
	maxUnitPrice = 1_000_000_000_000
)

func (in *RecurringInput) validate() error {
	invalid := func(field, message string) error {
		return errs.Invalid(errs.CodeValidation, "%s %s", field, message).WithField(field, message)
	}
	if len(in.Lines) == 0 {
		return invalid("lines", "is required")
	}
	if len(in.Lines) > maxLines {
		return invalid("lines", "must be 100 or fewer")
	}
	var total int64
	for i, l := range in.Lines {
		line, err := validateLine(i, DraftLineInput{
			Kind: l.Kind, Description: l.Description, Quantity: l.Quantity,
			UnitPriceMinor: l.UnitPriceMinor, PackageCredits: l.PackageCredits,
		})
		if err != nil {
			return err
		}
		if d := l.CreditsExpireDays; d != nil && (*d < 1 || *d > 3650 || line.Kind != LinePackage) {
			return invalid("lines", "credits_expire_days must be 1 to 3650, on a package line")
		}
		if l.Quantity > maxQuantity || l.UnitPriceMinor > maxUnitPrice || (l.PackageCredits != nil && *l.PackageCredits > maxCredits) {
			return invalid("lines", "has a quantity, price or credit count that is too large")
		}
		in.Lines[i].Kind, in.Lines[i].Description = line.Kind, line.Description
		total += line.AmountMinor
	}
	if total <= 0 {
		return invalid("lines", "must come to a positive amount")
	}
	if in.Cadence != CadenceWeekly && in.Cadence != CadenceMonthly {
		return invalid("cadence", "must be weekly or monthly")
	}
	if in.Every == 0 {
		in.Every = 1
	}
	if in.Every < 1 || in.Every > 12 {
		return invalid("every", "must be between 1 and 12")
	}
	if in.StartsOn.IsZero() {
		return invalid("starts_on", "is required")
	}
	in.StartsOn = truncateToDay(in.StartsOn)
	if in.EndsOn != nil && in.EndsOn.Before(in.StartsOn) {
		return invalid("ends_on", "must not be before starts_on")
	}
	if in.DueDays != nil && (*in.DueDays < 0 || *in.DueDays > 365) {
		return invalid("due_days", "must be between 0 and 365")
	}
	return nil
}

// SaveRecurring creates or replaces a repeating invoice, last write wins.
//
// One that starts today is made now rather than tomorrow morning, because
// this morning's run has already been.
func (s *Service) SaveRecurring(ctx context.Context, tx pgx.Tx, tenantID ids.ID, by *ids.ID, in RecurringInput) (RecurringInvoice, error) {
	if err := in.validate(); err != nil {
		return RecurringInvoice{}, err
	}
	if in.PaymentMethodID != nil {
		method, archived, err := s.paymentMethod(ctx, tx, *in.PaymentMethodID)
		if err != nil {
			return RecurringInvoice{}, err
		}
		if method == nil || archived {
			return RecurringInvoice{}, errs.NotFound("payment method")
		}
	}
	lines, err := json.Marshal(in.Lines)
	if err != nil {
		return RecurringInvoice{}, errs.Internal(err, "encode recurring lines")
	}
	today, err := s.practiceToday(ctx, tx)
	if err != nil {
		return RecurringInvoice{}, err
	}

	id := db.ResolveID(in.ID)
	existing, err := s.lockRecurring(ctx, tx, id)
	created := errs.KindOf(err) == errs.KindNotFound
	if err != nil && !created {
		return RecurringInvoice{}, err
	}

	var next *time.Time
	switch {
	case created:
		// Asked here and not left to the foreign key, which is checked without
		// row-level security and would accept another practice's client.
		var known bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL)`,
			in.ClientID).Scan(&known); err != nil {
			return RecurringInvoice{}, errs.Internal(err, "find who a recurring invoice is for")
		}
		if !known {
			return RecurringInvoice{}, errs.NotFound("client")
		}
		from := today
		if !in.StartsOn.Before(today.AddDate(0, 0, -startGrace)) {
			from = in.StartsOn
		}
		next = nextFrom(in.StartsOn, in.Cadence, in.Every, in.EndsOn, from)
	case existing.ClientID != in.ClientID:
		return RecurringInvoice{}, errs.Invalid(errs.CodeValidation, "a repeating invoice belongs to one client").
			WithField("client_id", "cannot be changed")
	default:
		// The day after the last one made, so that moving the schedule about
		// never bills the same day twice. A date already due and not yet made
		// is still owed while the schedule itself has not moved.
		from := today
		if existing.NextRunOn != nil && existing.NextRunOn.Time().Before(today) && existing.PausedAt == nil &&
			existing.StartsOn.Time().Equal(in.StartsOn) && existing.Cadence == in.Cadence && existing.Every == in.Every {
			from = existing.NextRunOn.Time()
		}
		if existing.LastRunOn != nil && !existing.LastRunOn.Time().Before(today) {
			from = existing.LastRunOn.Time().AddDate(0, 0, 1)
		}
		next = nextFrom(in.StartsOn, in.Cadence, in.Every, in.EndsOn, from)
	}

	if created {
		_, err = tx.Exec(ctx, `
			INSERT INTO recurring_invoices
				(id, tenant_id, client_id, currency, lines, notes, cadence, every, starts_on, ends_on,
				 next_run_on, auto_issue, due_days, payment_method_id, created_by)
			SELECT $1, $2, $3, default_currency, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
			  FROM tenants WHERE id = $2`,
			id, tenantID, in.ClientID, lines, strings.TrimSpace(in.Notes), string(in.Cadence), in.Every, in.StartsOn, in.EndsOn,
			next, in.AutoIssue, in.DueDays, in.PaymentMethodID, by)
		switch {
		case db.IsForeignKeyViolation(err):
			return RecurringInvoice{}, errs.NotFound("client")
		case db.IsUniqueViolation(err, "recurring_invoices_pkey"):
			// Deleted since, or another practice's: either way not theirs to save.
			return RecurringInvoice{}, errs.NotFound("recurring invoice")
		}
	} else {
		_, err = tx.Exec(ctx, `
			UPDATE recurring_invoices
			   SET lines = $2, notes = $3, cadence = $4, every = $5, starts_on = $6, ends_on = $7,
			       next_run_on = $8, auto_issue = $9, due_days = $10, payment_method_id = $11,
			       problem = CASE WHEN paused_at IS NULL THEN NULL ELSE problem END
			 WHERE id = $1`,
			id, lines, strings.TrimSpace(in.Notes), string(in.Cadence), in.Every, in.StartsOn, in.EndsOn,
			next, in.AutoIssue, in.DueDays, in.PaymentMethodID)
	}
	if err != nil {
		return RecurringInvoice{}, errs.Internal(err, "save recurring invoice")
	}
	if _, err := s.runRecurring(ctx, tx, tenantID, today, true, &id); err != nil {
		return RecurringInvoice{}, err
	}
	return s.GetRecurring(ctx, tx, id)
}

// PauseRecurring stops a repeating invoice, or starts it again. The dates
// that passed while it was stopped are not made up for: nobody was billing.
func (s *Service) PauseRecurring(ctx context.Context, tx pgx.Tx, tenantID, id ids.ID, paused bool) (RecurringInvoice, error) {
	r, err := s.lockRecurring(ctx, tx, id)
	if err != nil {
		return RecurringInvoice{}, err
	}
	if paused == (r.PausedAt != nil) {
		return r, nil
	}
	if paused {
		if _, err := tx.Exec(ctx, `UPDATE recurring_invoices SET paused_at = $2 WHERE id = $1`, id, s.clock.Now()); err != nil {
			return RecurringInvoice{}, errs.Internal(err, "pause recurring invoice")
		}
		return s.GetRecurring(ctx, tx, id)
	}
	today, err := s.practiceToday(ctx, tx)
	if err != nil {
		return RecurringInvoice{}, err
	}
	from := today
	if r.LastRunOn != nil && !r.LastRunOn.Time().Before(today) {
		from = r.LastRunOn.Time().AddDate(0, 0, 1)
	}
	if _, err := tx.Exec(ctx,
		`UPDATE recurring_invoices SET paused_at = NULL, problem = NULL, next_run_on = $2 WHERE id = $1`,
		id, nextFrom(r.StartsOn.Time(), r.Cadence, r.Every, r.ends(), from)); err != nil {
		return RecurringInvoice{}, errs.Internal(err, "resume recurring invoice")
	}
	if _, err := s.runRecurring(ctx, tx, tenantID, today, true, &id); err != nil {
		return RecurringInvoice{}, err
	}
	return s.GetRecurring(ctx, tx, id)
}

// DeleteRecurring ends a repeating invoice. What it already made stays.
func (s *Service) DeleteRecurring(ctx context.Context, tx pgx.Tx, id ids.ID) error {
	tag, err := tx.Exec(ctx,
		`UPDATE recurring_invoices SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, id)
	if err != nil {
		return errs.Internal(err, "delete recurring invoice")
	}
	if tag.RowsAffected() == 0 {
		return errs.NotFound("recurring invoice")
	}
	return nil
}

const recurringColumns = `
	id, client_id, currency, lines, notes, cadence, every, starts_on, ends_on, next_run_on, last_run_on,
	auto_issue, due_days, payment_method_id, paused_at, problem, created_at, updated_at, server_seq`

func scanRecurring(row pgx.Row) (RecurringInvoice, error) {
	var r RecurringInvoice
	var starts time.Time
	var ends, next, last *time.Time
	if err := row.Scan(&r.ID, &r.ClientID, &r.Currency, &r.Lines, &r.Notes, &r.Cadence, &r.Every, &starts, &ends, &next, &last,
		&r.AutoIssue, &r.DueDays, &r.PaymentMethodID, &r.PausedAt, &r.Problem, &r.CreatedAt, &r.UpdatedAt, &r.ServerSeq); err != nil {
		return RecurringInvoice{}, err
	}
	r.StartsOn, r.EndsOn, r.NextRunOn, r.LastRunOn = dates.Of(starts), dates.Ptr(ends), dates.Ptr(next), dates.Ptr(last)
	for _, l := range r.Lines {
		r.TotalMinor += int64(l.Quantity) * l.UnitPriceMinor
	}
	return r, nil
}

func (r RecurringInvoice) ends() *time.Time {
	if r.EndsOn == nil {
		return nil
	}
	return r.EndsOn.TimePtr()
}

func (s *Service) recurringBy(ctx context.Context, tx pgx.Tx, id ids.ID, lock string) (RecurringInvoice, error) {
	r, err := scanRecurring(tx.QueryRow(ctx,
		`SELECT `+recurringColumns+` FROM recurring_invoices WHERE id = $1 AND deleted_at IS NULL`+lock, id))
	if db.IsNoRows(err) {
		return RecurringInvoice{}, errs.NotFound("recurring invoice")
	}
	return r, errs.Wrap(err, "load recurring invoice")
}

// GetRecurring loads one repeating invoice.
func (s *Service) GetRecurring(ctx context.Context, tx pgx.Tx, id ids.ID) (RecurringInvoice, error) {
	return s.recurringBy(ctx, tx, id, "")
}

// lockRecurring holds the row, so an edit and the worker's run take turns.
func (s *Service) lockRecurring(ctx context.Context, tx pgx.Tx, id ids.ID) (RecurringInvoice, error) {
	return s.recurringBy(ctx, tx, id, " FOR UPDATE")
}

// ListRecurring returns the practice's repeating invoices, soonest first, or
// one client's.
func (s *Service) ListRecurring(ctx context.Context, tx pgx.Tx, clientID *ids.ID) ([]RecurringInvoice, error) {
	rows, err := tx.Query(ctx, `SELECT `+recurringColumns+`
		  FROM recurring_invoices
		 WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR client_id = $1)
		 ORDER BY next_run_on NULLS LAST, id`, clientID)
	if err != nil {
		return nil, errs.Internal(err, "list recurring invoices")
	}
	defer rows.Close()
	out := []RecurringInvoice{}
	for rows.Next() {
		r, err := scanRecurring(rows)
		if err != nil {
			return nil, errs.Internal(err, "read a recurring invoice")
		}
		out = append(out, r)
	}
	return out, errs.Wrap(rows.Err(), "read recurring invoices")
}

// RunRecurring makes every invoice that has fallen due by today, and returns
// how many. planActive is false when the practice's plan has lapsed; then the
// dates pass unbilled, because the practice's records are read-only.
func (s *Service) RunRecurring(ctx context.Context, tx pgx.Tx, tenantID ids.ID, today time.Time, planActive bool) (int, error) {
	return s.runRecurring(ctx, tx, tenantID, today, planActive, nil)
}

func (s *Service) runRecurring(ctx context.Context, tx pgx.Tx, tenantID ids.ID, today time.Time, planActive bool, only *ids.ID) (int, error) {
	rows, err := tx.Query(ctx, `SELECT `+recurringColumns+`
		  FROM recurring_invoices
		 WHERE deleted_at IS NULL AND paused_at IS NULL AND next_run_on <= $1 AND ($2::uuid IS NULL OR id = $2)
		 ORDER BY next_run_on, id
		   FOR UPDATE`, today, only)
	if err != nil {
		return 0, errs.Internal(err, "find recurring invoices due")
	}
	due, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (RecurringInvoice, error) { return scanRecurring(row) })
	if err != nil {
		return 0, errs.Internal(err, "read recurring invoices due")
	}
	made := 0
	for _, r := range due {
		n, err := s.runOne(ctx, tx, tenantID, r, today, planActive)
		if err != nil {
			return 0, err
		}
		made += n
	}
	return made, nil
}

func (s *Service) runOne(ctx context.Context, tx pgx.Tx, tenantID ids.ID, r RecurringInvoice, today time.Time, planActive bool) (int, error) {
	var training bool
	if err := tx.QueryRow(ctx,
		`SELECT deleted_at IS NULL AND status IN ('active', 'lead') FROM clients WHERE id = $1`, r.ClientID).Scan(&training); err != nil {
		return 0, errs.Internal(err, "load who a recurring invoice is for")
	}
	if !training {
		_, err := tx.Exec(ctx, `UPDATE recurring_invoices SET paused_at = $2, problem = $3 WHERE id = $1`,
			r.ID, s.clock.Now(), string(ProblemClientInactive))
		return 0, errs.Wrap(err, "pause recurring invoice")
	}

	made := 0
	var problem *RecurringProblem
	next := r.NextRunOn.TimePtr()
	// More than once only when the worker was away for longer than an
	// interval. Each period was coached, so each is billed.
	for next != nil && !next.After(today) {
		if planActive {
			issued, err := s.makeRecurring(ctx, tx, tenantID, r, today)
			if err != nil {
				return 0, err
			}
			if r.AutoIssue && !issued {
				left := ProblemLeftAsDraft
				problem = &left
			}
			made++
		} else {
			lapsed := ProblemPlanLapsed
			problem = &lapsed
		}
		next = nextFrom(r.StartsOn.Time(), r.Cadence, r.Every, r.ends(), next.AddDate(0, 0, 1))
	}
	var last *time.Time
	if made > 0 {
		last = &today
	}
	if _, err := tx.Exec(ctx, `
		UPDATE recurring_invoices
		   SET next_run_on = $2, last_run_on = coalesce($3, last_run_on), problem = $4 WHERE id = $1`,
		r.ID, next, last, problem); err != nil {
		return 0, errs.Internal(err, "move recurring invoice on")
	}
	return made, nil
}

// makeRecurring writes one invoice, and issues it when asked to. It goes
// through the same CreateDraft and Issue as one made by hand, so the numbers
// stay gap-free and the ledger is posted the one way there is.
func (s *Service) makeRecurring(ctx context.Context, tx pgx.Tx, tenantID ids.ID, r RecurringInvoice, today time.Time) (issued bool, err error) {
	in := CreateDraftInput{ClientID: r.ClientID, Currency: r.Currency, Notes: r.Notes}
	if r.DueDays != nil {
		due := today.AddDate(0, 0, *r.DueDays)
		in.DueDate = &due
	}
	for _, l := range r.Lines {
		line := DraftLineInput{
			Kind: l.Kind, Description: l.Description, Quantity: l.Quantity,
			UnitPriceMinor: l.UnitPriceMinor, PackageCredits: l.PackageCredits,
		}
		if l.CreditsExpireDays != nil {
			expires := today.AddDate(0, 0, *l.CreditsExpireDays)
			line.CreditsExpireOn = &expires
		}
		in.Lines = append(in.Lines, line)
	}
	draft, err := s.CreateDraft(ctx, tx, tenantID, in)
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE invoices SET recurring_invoice_id = $2 WHERE id = $1`, draft.ID, r.ID); err != nil {
		return false, errs.Internal(err, "mark where an invoice came from")
	}
	if !r.AutoIssue {
		return false, nil
	}

	// In a savepoint: a refusal (a payment method archived since) leaves the
	// draft for the trainer and takes nothing else with it. A fault of ours
	// fails the run, which rolls back and is tried again.
	sp, err := tx.Begin(ctx)
	if err != nil {
		return false, errs.Internal(err, "open savepoint")
	}
	_, err = s.Issue(ctx, sp, tenantID, IssueInput{InvoiceID: draft.ID, IssueDate: today, PaymentMethodID: r.PaymentMethodID})
	if err == nil {
		return true, errs.Wrap(sp.Commit(ctx), "issue recurring invoice")
	}
	if rbErr := sp.Rollback(ctx); rbErr != nil {
		return false, errs.Internal(errors.Join(err, rbErr), "undo issuing a recurring invoice")
	}
	if errs.KindOf(err) == errs.KindInternal {
		return false, err
	}
	return false, nil
}

// countFromIssue moves the dates on a draft a repeating invoice made by the
// days it waited to be checked. "Seven days to pay" is seven days from when the
// client is billed: without this a draft left for longer than that could not
// be issued at all, and a pack would lose the days its draft had waited.
func (s *Service) countFromIssue(ctx context.Context, tx pgx.Tx, invoice *Invoice, issueDate time.Time) error {
	if invoice.RecurringInvoiceID == nil {
		return nil
	}
	// Held from here because draftDealtWith writes it: the worker takes it
	// before the invoice counter, and so must this.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM recurring_invoices WHERE id = $1 FOR UPDATE`, *invoice.RecurringInvoiceID); err != nil {
		return errs.Internal(err, "lock recurring invoice")
	}
	var waited int
	if err := tx.QueryRow(ctx, `
		SELECT greatest($2::date - (i.created_at AT TIME ZONE t.timezone)::date, 0)
		  FROM invoices i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = $1`,
		invoice.ID, issueDate).Scan(&waited); err != nil {
		return errs.Internal(err, "count how long a draft waited")
	}
	if waited == 0 {
		return nil
	}
	if invoice.DueDate != nil {
		due := invoice.DueDate.AddDate(0, 0, waited)
		invoice.DueDate = &due
	}
	for i := range invoice.Lines {
		l := &invoice.Lines[i]
		if l.CreditsExpireOn == nil {
			continue
		}
		expires := l.CreditsExpireOn.AddDate(0, 0, waited)
		l.CreditsExpireOn = &expires
		if _, err := tx.Exec(ctx, `UPDATE invoice_lines SET credits_expire_on = $2 WHERE id = $1`, l.ID, expires); err != nil {
			return errs.Internal(err, "move a pack's expiry")
		}
	}
	return nil
}

// draftDealtWith stops a repeating invoice saying that a draft is waiting, once
// the last one that was has been issued or thrown away.
func (s *Service) draftDealtWith(ctx context.Context, tx pgx.Tx, invoiceID ids.ID) error {
	_, err := tx.Exec(ctx, `
		UPDATE recurring_invoices r SET problem = NULL
		  FROM invoices i
		 WHERE i.id = $1 AND r.id = i.recurring_invoice_id AND r.problem = $2
		   AND NOT EXISTS (SELECT 1 FROM invoices o
		                    WHERE o.recurring_invoice_id = r.id AND o.id <> i.id
		                      AND o.status = 'draft' AND o.deleted_at IS NULL)`,
		invoiceID, string(ProblemLeftAsDraft))
	return errs.Wrap(err, "clear a recurring invoice's problem")
}
