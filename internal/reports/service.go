// Package reports answers the questions a trainer asks of their books: what
// did I earn, what did I spend, what came in, who still owes me.
//
// Every figure is computed from the journal when it is asked for. Nothing is
// cached and nothing is mirrored to a device, so a report can never be a
// stale copy of the books, only a fresh reading of them.
package reports

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Service builds the reports.
type Service struct {
	billing *billing.Service
	ledger  *ledger.Service
	clock   clock.Clock
}

// NewService builds the reports service.
func NewService(b *billing.Service, l *ledger.Service, c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{billing: b, ledger: l, clock: c}
}

// Practice is what every report needs to know about whose books these are.
type Practice struct {
	Currency string
	Location *time.Location
	// Today is the practice's own calendar date: at 01:00 on the first in
	// Dubai, this month is the new one, whatever UTC says.
	Today time.Time
}

// LoadPractice reads the practice's currency and clock. An unreadable stored
// zone falls back to UTC rather than losing the report.
func LoadPractice(ctx context.Context, tx pgx.Tx, tenantID ids.ID, now time.Time) (Practice, error) {
	var p Practice
	var zone string
	if err := tx.QueryRow(ctx, `SELECT default_currency, timezone FROM tenants WHERE id = $1`,
		tenantID).Scan(&p.Currency, &zone); err != nil {
		return Practice{}, errs.Internal(err, "load practice for report")
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.UTC
	}
	p.Location = loc
	p.Today = dates.Of(now.In(loc)).Time()
	return p, nil
}

// Period is an inclusive range of calendar days.
type Period struct{ From, To time.Time }

// ParsePeriod reads from and to, defaulting to the practice's month to date.
func ParsePeriod(from, to string, p Practice) (Period, error) {
	period := Period{From: monthOf(p.Today), To: p.Today}
	for _, f := range []struct {
		name, raw string
		dst       *time.Time
	}{{"from", from, &period.From}, {"to", to, &period.To}} {
		if f.raw == "" {
			continue
		}
		d, err := dates.Parse(f.raw)
		if err != nil {
			return Period{}, errs.Invalid(errs.CodeValidation, "%s is not a date", f.name).
				WithField(f.name, "must be YYYY-MM-DD")
		}
		*f.dst = d.Time()
	}
	if period.To.Before(period.From) {
		return Period{}, errs.Invalid(errs.CodeValidation, "the period ends before it starts").
			WithField("to", "must not be before from")
	}
	return period, nil
}

func monthOf(day time.Time) time.Time {
	return time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, time.UTC)
}

// ProfitAndLoss is trading over a period. Dates are calendar dates.
type ProfitAndLoss struct {
	From             dates.Date              `json:"from"`
	To               dates.Date              `json:"to"`
	Currency         string                  `json:"currency"`
	Revenue          []ledger.AccountBalance `json:"revenue"`
	Expenses         []ledger.AccountBalance `json:"expenses"`
	GrossRevenue     int64                   `json:"gross_revenue_minor"`
	OperatingExpense int64                   `json:"operating_expenses_minor"`
	NetProfit        int64                   `json:"net_profit_minor"`
}

// ProfitAndLoss reports what was earned and spent.
func (s *Service) ProfitAndLoss(ctx context.Context, tx pgx.Tx, practice Practice, p Period) (ProfitAndLoss, error) {
	pl, err := s.ledger.ProfitAndLoss(ctx, tx, p.From, p.To, practice.Currency)
	if err != nil {
		return ProfitAndLoss{}, err
	}
	return ProfitAndLoss{
		From: dates.Of(p.From), To: dates.Of(p.To), Currency: practice.Currency,
		Revenue: moved(pl.Revenue), Expenses: moved(pl.Expenses),
		GrossRevenue: pl.GrossRevenue, OperatingExpense: pl.OperatingExpense, NetProfit: pl.NetProfit,
	}, nil
}

// moved drops accounts that came to nothing over the period: an expense
// entered and voided is not a line worth reading. The totals are unchanged.
func moved(accounts []ledger.AccountBalance) []ledger.AccountBalance {
	out := []ledger.AccountBalance{}
	for _, a := range accounts {
		if a.Balance != 0 {
			out = append(out, a)
		}
	}
	return out
}

// TrialBalance is every account's position at a date.
type TrialBalance struct {
	AsOf         dates.Date              `json:"as_of"`
	Currency     string                  `json:"currency"`
	Accounts     []ledger.AccountBalance `json:"accounts"`
	TotalDebits  int64                   `json:"total_debits_minor"`
	TotalCredits int64                   `json:"total_credits_minor"`
	Balanced     bool                    `json:"balanced"`
}

// TrialBalance reports every account as at a date.
func (s *Service) TrialBalance(ctx context.Context, tx pgx.Tx, practice Practice, asOf time.Time) (TrialBalance, error) {
	tb, err := s.ledger.TrialBalance(ctx, tx, asOf, practice.Currency)
	if err != nil {
		return TrialBalance{}, err
	}
	out := TrialBalance{
		AsOf: dates.Of(asOf), Currency: practice.Currency, Accounts: tb.Accounts,
		TotalDebits: tb.TotalDebits, TotalCredits: tb.TotalCredits, Balanced: tb.InBalance(),
	}
	if out.Accounts == nil {
		out.Accounts = []ledger.AccountBalance{}
	}
	return out, nil
}

// Collected is money that came in by one instrument.
type Collected struct {
	Instrument  ledger.Instrument `json:"instrument"`
	AmountMinor int64             `json:"amount_minor"`
}

// CashMonth is one month's money in.
type CashMonth struct {
	Month        dates.Date  `json:"month"`
	TotalMinor   int64       `json:"total_minor"`
	ByInstrument []Collected `json:"by_instrument"`
}

// Cash is what clients paid over a period.
type Cash struct {
	From         dates.Date  `json:"from"`
	To           dates.Date  `json:"to"`
	Currency     string      `json:"currency"`
	TotalMinor   int64       `json:"total_minor"`
	ByInstrument []Collected `json:"by_instrument"`
	Months       []CashMonth `json:"months"`
}

// instrumentOrder is the order instruments are listed in, everywhere.
var instrumentOrder = []ledger.Instrument{
	ledger.InstrumentBankTransfer, ledger.InstrumentCash,
	ledger.InstrumentDigitalWallet, ledger.InstrumentCheque,
}

// CashCollected reports money in by instrument and month. Every month of the
// period is listed, including the ones nothing came in.
func (s *Service) CashCollected(ctx context.Context, tx pgx.Tx, practice Practice, p Period) (Cash, error) {
	// The month list is built in memory, so its length is bounded. Ten years
	// is past any question asked on a phone.
	if p.To.After(p.From.AddDate(10, 0, 0)) {
		return Cash{}, errs.Invalid(errs.CodeValidation, "that period is too long").
			WithField("from", "must be within ten years of to")
	}
	lines, err := s.ledger.CashCollected(ctx, tx, p.From, p.To)
	if err != nil {
		return Cash{}, err
	}

	byMonth := map[string]map[ledger.Instrument]int64{}
	total := map[ledger.Instrument]int64{}
	for _, l := range lines {
		key := dates.Of(l.Month).String()
		if byMonth[key] == nil {
			byMonth[key] = map[ledger.Instrument]int64{}
		}
		byMonth[key][l.Instrument] += l.AmountMinor
		total[l.Instrument] += l.AmountMinor
	}

	out := Cash{From: dates.Of(p.From), To: dates.Of(p.To), Currency: practice.Currency, Months: []CashMonth{}}
	out.ByInstrument, out.TotalMinor = inOrder(total)
	for m := monthOf(p.From); !m.After(p.To); m = m.AddDate(0, 1, 0) {
		month := CashMonth{Month: dates.Of(m)}
		month.ByInstrument, month.TotalMinor = inOrder(byMonth[month.Month.String()])
		out.Months = append(out.Months, month)
	}
	return out, nil
}

func inOrder(amounts map[ledger.Instrument]int64) ([]Collected, int64) {
	out := []Collected{}
	var total int64
	for _, i := range instrumentOrder {
		if amounts[i] != 0 {
			out = append(out, Collected{Instrument: i, AmountMinor: amounts[i]})
			total += amounts[i]
		}
	}
	return out, total
}

// OverviewMonth is one month of the books, at a glance.
type OverviewMonth struct {
	Month            dates.Date `json:"month"`
	EarnedMinor      int64      `json:"earned_minor"`
	ExpensesMinor    int64      `json:"expenses_minor"`
	CollectedMinor   int64      `json:"collected_minor"`
	OutstandingMinor int64      `json:"outstanding_minor"`
	UnearnedMinor    int64      `json:"unearned_minor"`
}

// Overview is the last few months side by side, oldest first.
type Overview struct {
	Currency string          `json:"currency"`
	Months   []OverviewMonth `json:"months"`
}

// maxOverviewMonths is two years: a chart of more than that is unreadable on
// a phone.
const maxOverviewMonths = 24

// Overview reports the last count months, this one included.
func (s *Service) Overview(ctx context.Context, tx pgx.Tx, practice Practice, count int) (Overview, error) {
	if count < 1 || count > maxOverviewMonths {
		return Overview{}, errs.Invalid(errs.CodeValidation, "that is not a number of months to show").
			WithField("months", "must be between 1 and 24")
	}
	series, err := s.ledger.MonthlySeries(ctx, tx, monthOf(practice.Today).AddDate(0, 1-count, 0), count)
	if err != nil {
		return Overview{}, err
	}
	out := Overview{Currency: practice.Currency, Months: make([]OverviewMonth, 0, len(series))}
	for _, m := range series {
		out.Months = append(out.Months, OverviewMonth{
			Month: dates.Of(m.Month), EarnedMinor: m.Earned, ExpensesMinor: m.Expenses,
			CollectedMinor: m.Collected, OutstandingMinor: m.Outstanding, UnearnedMinor: m.Unearned,
		})
	}
	return out, nil
}
