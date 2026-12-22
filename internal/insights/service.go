// Package insights answers two questions a trainer asks of their practice:
// who might be leaving, and how is it going.
//
// Everything here is worked out when it is read and none of it is stored. The
// money is the ledger's: what a client was worth is the revenue recognised on
// their journal entries, never a second sum over invoices that could disagree
// with the books.
//
// The app works out the same things from the records on the phone
// (app/src/features/retention.ts), so that they are there without a signal.
// The definitions below are the ones it follows; change both together.
package insights

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/reports"
)

const (
	// expiringWithin is how soon a pack's end is worth a message.
	expiringWithin = 14
	// trendDays is the length of each half of the attendance comparison.
	trendDays = 28
	// trendFloor is how many sessions the earlier half needs before a drop
	// means anything: from two to one is a holiday, not a trend.
	trendFloor = 3
	// defaultInactiveDays stands in for a practice that has not said.
	defaultInactiveDays = 21
	// MaxMonths bounds the period.
	MaxMonths = 24
)

// RiskKind is a reason to talk to a client before they leave.
type RiskKind string

// The reasons, in the order they are worth acting on.
const (
	RiskInactive   RiskKind = "inactive"
	RiskFalling    RiskKind = "falling_attendance"
	RiskExpiring   RiskKind = "pack_expiring"
	RiskLowCredits RiskKind = "low_credits"
)

// Risk is one reason, with the numbers that make it one.
type Risk struct {
	Kind RiskKind `json:"kind"`
	// Days since they last trained, or until their pack ends.
	Days *int `json:"days,omitempty"`
	// Credits left: in the pack that is ending, or altogether.
	Credits *int `json:"credits,omitempty"`
	// Recent and Previous are sessions attended in the last four weeks and
	// the four before them.
	Recent   *int `json:"recent,omitempty"`
	Previous *int `json:"previous,omitempty"`
}

// AtRisk is a client with at least one reason.
type AtRisk struct {
	ClientID   ids.ID `json:"client_id"`
	ClientName string `json:"client_name"`
	Reasons    []Risk `json:"reasons"`
}

// Month is who trained in one calendar month.
type Month struct {
	Month dates.Date `json:"month"`
	// Clients trained at least once in it.
	Clients int `json:"clients"`
	// Returned are those of them who had trained in the month before.
	Returned int `json:"returned"`
	// Previous is how many trained in the month before.
	Previous int `json:"previous"`
}

// Retention is the share of clients who came back the following month, over
// every finished month of the period. Rate is nil with nobody to measure.
type Retention struct {
	Rate     *float64 `json:"rate"`
	Returned int      `json:"returned"`
	Of       int      `json:"of"`
}

// Lifetime is how long clients have stayed: first to last day trained,
// averaged. Those still training count as far as they have got.
type Lifetime struct {
	AverageDays *int `json:"average_days"`
	Clients     int  `json:"clients"`
}

// Attendance is how booked places ended.
type Attendance struct {
	Completed      int      `json:"completed"`
	NoShows        int      `json:"no_shows"`
	LateCancels    int      `json:"late_cancels"`
	NoShowRate     *float64 `json:"no_show_rate"`
	LateCancelRate *float64 `json:"late_cancel_rate"`
}

// Hour is how many sessions started in one hour of one weekday, on the
// practice's own clock. Weekday 0 is Sunday.
type Hour struct {
	Weekday  int `json:"weekday"`
	Hour     int `json:"hour"`
	Sessions int `json:"sessions"`
}

// ClientRevenue is what one client earned the practice.
type ClientRevenue struct {
	ClientID     ids.ID `json:"client_id"`
	ClientName   string `json:"client_name"`
	RevenueMinor int64  `json:"revenue_minor"`
}

// Revenue is what was earned, and from whom. Unattributed is revenue no
// client's record explains, such as a manual adjustment, so that the parts
// always add up to the profit and loss report's total.
type Revenue struct {
	TotalMinor        int64           `json:"total_minor"`
	UnattributedMinor int64           `json:"unattributed_minor"`
	PerClientMinor    *int64          `json:"per_client_minor"`
	Clients           []ClientRevenue `json:"clients"`
}

// Insights is the whole answer.
type Insights struct {
	From          dates.Date `json:"from"`
	To            dates.Date `json:"to"`
	Currency      string     `json:"currency"`
	InactiveAfter int        `json:"inactive_after_days"`
	AtRisk        []AtRisk   `json:"at_risk"`
	Months        []Month    `json:"months"`
	Retention     Retention  `json:"retention"`
	Lifetime      Lifetime   `json:"lifetime"`
	Attendance    Attendance `json:"attendance"`
	BusiestHours  []Hour     `json:"busiest_hours"`
	Revenue       Revenue    `json:"revenue"`
}

// Service works the insights out.
type Service struct {
	ledger *ledger.Service
	clock  clock.Clock
}

// NewService builds the insights service.
func NewService(l *ledger.Service, c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{ledger: l, clock: c}
}

// trained is every day a client trained: a session they attended, on the
// practice's clock, or a workout logged for them. A client coached online has
// only the second. $1 is the practice's time zone and $2 its today.
const trained = `
	trained AS (
		SELECT sa.client_id, (s.starts_at AT TIME ZONE $1)::date AS day
		  FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
		 WHERE sa.status = 'completed' AND (s.starts_at AT TIME ZONE $1)::date <= $2
		UNION
		SELECT client_id, performed_on FROM workout_sessions
		 WHERE deleted_at IS NULL AND performed_on <= $2)`

// Report works out the insights over the last so many calendar months, this
// one included. It is one transaction, so its parts agree with each other.
func (s *Service) Report(ctx context.Context, tx pgx.Tx, tenantID ids.ID, months int) (Insights, error) {
	if months < 1 || months > MaxMonths {
		return Insights{}, errs.Invalid(errs.CodeValidation, "months must be between 1 and %d", MaxMonths).
			WithField("months", "is out of range")
	}
	now := s.clock.Now()
	p, err := reports.LoadPractice(ctx, tx, tenantID, now)
	if err != nil {
		return Insights{}, err
	}
	from := time.Date(p.Today.Year(), p.Today.Month()-time.Month(months-1), 1, 0, 0, 0, 0, time.UTC)
	out := Insights{From: dates.Of(from), To: dates.Of(p.Today), Currency: p.Currency}

	if out.AtRisk, out.InactiveAfter, err = s.atRisk(ctx, tx, tenantID, p, now); err != nil {
		return Insights{}, err
	}
	if out.Months, out.Retention, err = s.months(ctx, tx, p, from); err != nil {
		return Insights{}, err
	}
	if out.Lifetime, err = s.lifetime(ctx, tx, p); err != nil {
		return Insights{}, err
	}
	if out.Attendance, err = s.attendance(ctx, tx, p, from, now); err != nil {
		return Insights{}, err
	}
	if out.BusiestHours, err = s.busiest(ctx, tx, p, from, now); err != nil {
		return Insights{}, err
	}
	out.Revenue, err = s.revenue(ctx, tx, p, from)
	return out, err
}

func (s *Service) atRisk(ctx context.Context, tx pgx.Tx, tenantID ids.ID, p reports.Practice, now time.Time) ([]AtRisk, int, error) {
	var inactiveAfter, threshold int
	if err := tx.QueryRow(ctx, `
		SELECT coalesce(nullif((automations->>'inactive_after_days')::int, 0), $2), low_balance_threshold
		  FROM tenants WHERE id = $1`, tenantID, defaultInactiveDays).Scan(&inactiveAfter, &threshold); err != nil {
		return nil, 0, errs.Internal(err, "load what counts as at risk")
	}
	rows, err := tx.Query(ctx, `
		WITH `+trained+`
		SELECT c.id, c.full_name, $2::date - t.last, coalesce(a.recent, 0), coalesce(a.previous, 0),
		       EXISTS (SELECT 1 FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
		                WHERE sa.client_id = c.id AND s.starts_at >= $3 AND s.status <> 'cancelled'
		                  AND sa.status = 'scheduled'),
		       k.had, coalesce(k.credits, 0), e.expires_at - $2::date, e.credits_remaining
		  FROM clients c
		  LEFT JOIN LATERAL (SELECT max(day) AS last FROM trained WHERE client_id = c.id) t ON true
		  LEFT JOIN LATERAL (
		         SELECT count(*) FILTER (WHERE d > $2::date - $4::int) AS recent,
		                count(*) FILTER (WHERE d <= $2::date - $4::int AND d > $2::date - 2 * $4::int) AS previous
		           FROM (SELECT (s.starts_at AT TIME ZONE $1)::date AS d
		                   FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
		                  WHERE sa.client_id = c.id AND sa.status = 'completed') x WHERE d <= $2) a ON true
		  LEFT JOIN LATERAL (
		         SELECT count(*) > 0 AS had,
		                sum(credits_remaining) FILTER (WHERE status IN ('active', 'exhausted')
		                  AND (expires_at IS NULL OR expires_at >= $2)) AS credits
		           FROM packages WHERE client_id = c.id AND status <> 'void') k ON true
		  LEFT JOIN LATERAL (
		         SELECT expires_at, credits_remaining FROM packages
		          WHERE client_id = c.id AND status = 'active' AND credits_remaining > 0
		            AND expires_at BETWEEN $2 AND $2::date + $5::int
		          ORDER BY expires_at, id LIMIT 1) e ON true
		 WHERE c.deleted_at IS NULL AND c.status = 'active'
		 ORDER BY c.full_name, c.id`,
		p.Location.String(), p.Today, now, trendDays, expiringWithin)
	if err != nil {
		return nil, 0, errs.Internal(err, "find clients at risk")
	}
	defer rows.Close()
	out := []AtRisk{}
	for rows.Next() {
		var c AtRisk
		var since, expiresIn, expiring *int
		var recent, previous, credits int
		var booked, had bool
		if err := rows.Scan(&c.ClientID, &c.ClientName, &since, &recent, &previous, &booked, &had, &credits, &expiresIn, &expiring); err != nil {
			return nil, 0, errs.Internal(err, "read a client at risk")
		}
		// Gone quiet says all that falling attendance would.
		if since != nil && *since >= inactiveAfter && !booked {
			c.Reasons = append(c.Reasons, Risk{Kind: RiskInactive, Days: since})
		} else if previous >= trendFloor && recent*3 <= previous*2 {
			c.Reasons = append(c.Reasons, Risk{Kind: RiskFalling, Recent: &recent, Previous: &previous})
		}
		if expiresIn != nil {
			c.Reasons = append(c.Reasons, Risk{Kind: RiskExpiring, Days: expiresIn, Credits: expiring})
		}
		// Someone who never bought a pack is not running out of one.
		if had && credits <= threshold {
			c.Reasons = append(c.Reasons, Risk{Kind: RiskLowCredits, Credits: &credits})
		}
		if len(c.Reasons) > 0 {
			out = append(out, c)
		}
	}
	return out, inactiveAfter, errs.Wrap(rows.Err(), "read clients at risk")
}

func (s *Service) months(ctx context.Context, tx pgx.Tx, p reports.Practice, from time.Time) ([]Month, Retention, error) {
	rows, err := tx.Query(ctx, `
		WITH `+trained+`,
		seen AS (SELECT DISTINCT client_id, date_trunc('month', day)::date AS month FROM trained)
		SELECT m::date,
		       (SELECT count(*) FROM seen WHERE month = m::date),
		       (SELECT count(*) FROM seen a JOIN seen b ON b.client_id = a.client_id
		         WHERE a.month = m::date AND b.month = (m - interval '1 month')::date),
		       (SELECT count(*) FROM seen WHERE month = (m - interval '1 month')::date)
		  FROM generate_series($3::date::timestamp, $2::date::timestamp, interval '1 month') m ORDER BY m`,
		p.Location.String(), p.Today, from)
	if err != nil {
		return nil, Retention{}, errs.Internal(err, "count clients by month")
	}
	defer rows.Close()
	out := []Month{}
	var kept Retention
	for rows.Next() {
		var m Month
		var month time.Time
		if err := rows.Scan(&month, &m.Clients, &m.Returned, &m.Previous); err != nil {
			return nil, Retention{}, errs.Internal(err, "read a month")
		}
		m.Month = dates.Of(month)
		// This month is not over: whoever has not been yet still may.
		if month.AddDate(0, 1, 0).After(p.Today) {
			out = append(out, m)
			continue
		}
		kept.Returned += m.Returned
		kept.Of += m.Previous
		out = append(out, m)
	}
	kept.Rate = rate(kept.Returned, kept.Of)
	return out, kept, errs.Wrap(rows.Err(), "read months")
}

func (s *Service) lifetime(ctx context.Context, tx pgx.Tx, p reports.Practice) (Lifetime, error) {
	var l Lifetime
	err := tx.QueryRow(ctx, `
		WITH `+trained+`
		SELECT count(*), round(avg(days))::int
		  FROM (SELECT max(t.day) - min(t.day) AS days FROM trained t
		          JOIN clients c ON c.id = t.client_id AND c.deleted_at IS NULL
		         GROUP BY t.client_id) x`,
		p.Location.String(), p.Today).Scan(&l.Clients, &l.AverageDays)
	return l, wrapInternal(err, "average how long clients stay")
}

func (s *Service) attendance(ctx context.Context, tx pgx.Tx, p reports.Practice, from, now time.Time) (Attendance, error) {
	var a Attendance
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE sa.status = 'completed'),
		       count(*) FILTER (WHERE sa.status = 'no_show'),
		       count(*) FILTER (WHERE sa.status = 'late_cancel')
		  FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
		 WHERE s.starts_at >= $1 AND s.starts_at <= $2`,
		midnight(from, p.Location), now).Scan(&a.Completed, &a.NoShows, &a.LateCancels); err != nil {
		return Attendance{}, errs.Internal(err, "count attendance")
	}
	all := a.Completed + a.NoShows + a.LateCancels
	a.NoShowRate, a.LateCancelRate = rate(a.NoShows, all), rate(a.LateCancels, all)
	return a, nil
}

func (s *Service) busiest(ctx context.Context, tx pgx.Tx, p reports.Practice, from, now time.Time) ([]Hour, error) {
	rows, err := tx.Query(ctx, `
		SELECT extract(dow FROM starts_at AT TIME ZONE $1)::int, extract(hour FROM starts_at AT TIME ZONE $1)::int, count(*)
		  FROM sessions
		 WHERE status <> 'cancelled' AND starts_at >= $2 AND starts_at <= $3
		 GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2`,
		p.Location.String(), midnight(from, p.Location), now)
	if err != nil {
		return nil, errs.Internal(err, "count sessions by hour")
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Hour, error) {
		var h Hour
		err := row.Scan(&h.Weekday, &h.Hour, &h.Sessions)
		return h, err
	})
	return out, wrapInternal(err, "read sessions by hour")
}

// revenue splits the ledger's revenue by client. An entry is a client's when
// one of their credits or one of their invoices points at it, or when it
// reverses one that is; each entry is counted once however many of their packs
// a session drew on.
func (s *Service) revenue(ctx context.Context, tx pgx.Tx, p reports.Practice, from time.Time) (Revenue, error) {
	pl, err := s.ledger.ProfitAndLoss(ctx, tx, from, p.Today, p.Currency)
	if err != nil {
		return Revenue{}, err
	}
	rows, err := tx.Query(ctx, `
		WITH own AS (
			SELECT client_id, journal_entry_id AS entry_id FROM credit_transactions WHERE journal_entry_id IS NOT NULL
			UNION
			SELECT client_id, journal_entry_id FROM invoices WHERE journal_entry_id IS NOT NULL),
		entries AS (
			SELECT client_id, entry_id FROM own
			UNION
			SELECT o.client_id, r.id FROM own o JOIN journal_entries r ON r.reverses_id = o.entry_id)
		SELECT c.id, c.full_name, sum(l.credit_minor - l.debit_minor)::bigint
		  FROM entries x
		  JOIN clients c ON c.id = x.client_id
		  JOIN journal_entries e ON e.id = x.entry_id AND e.entry_date BETWEEN $1 AND $2
		  JOIN journal_lines l ON l.entry_id = e.id
		  JOIN accounts a ON a.id = l.account_id AND a.type = 'revenue'
		 GROUP BY c.id, c.full_name
		HAVING sum(l.credit_minor - l.debit_minor) <> 0
		 ORDER BY 3 DESC, 2, 1`, from, p.Today)
	if err != nil {
		return Revenue{}, errs.Internal(err, "split revenue by client")
	}
	out := Revenue{TotalMinor: pl.GrossRevenue, UnattributedMinor: pl.GrossRevenue}
	out.Clients, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (ClientRevenue, error) {
		var c ClientRevenue
		err := row.Scan(&c.ClientID, &c.ClientName, &c.RevenueMinor)
		return c, err
	})
	if err != nil {
		return Revenue{}, errs.Internal(err, "read revenue by client")
	}
	for _, c := range out.Clients {
		out.UnattributedMinor -= c.RevenueMinor
	}
	if n := int64(len(out.Clients)); n > 0 {
		each := (out.TotalMinor - out.UnattributedMinor) / n
		out.PerClientMinor = &each
	}
	return out, nil
}

func midnight(day time.Time, loc *time.Location) time.Time {
	return time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, loc)
}

func rate(part, whole int) *float64 {
	if whole == 0 {
		return nil
	}
	r := float64(part) / float64(whole)
	return &r
}

func wrapInternal(err error, message string) error {
	if err == nil {
		return nil
	}
	return errs.Internal(err, "%s", message)
}
