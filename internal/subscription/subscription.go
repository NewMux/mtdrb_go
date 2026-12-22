// Package subscription holds a practice's plan state and decides when it
// counts.
//
// It is plan *state*, not billing. Nothing here takes a payment: cmd/admin
// sets a plan today, and a store provider will set the same columns later
// (see Provider). What this package owns is the meaning of that state — when
// an account has lapsed, and whether lapsing locks anything — so that one
// answer serves the route guard and the plan summary.
//
// Three rules shape it.
//
// There is one plan (docs/PLAN-v2.md, "Single plan; no client limits or plan
// gating"). Every practice gets the whole product: no client or location
// caps and no feature gating, whatever the plan column says. "trial" and
// "pro" stay as states so a store subscription can record where a practice
// stands, not as tiers with different entitlements.
//
// Nothing locks without a way to pay. Until the app can sell the plan (an App
// Store subscription feeding Provider), a trial that ends must not stop a
// trainer's sync: the only way out would be an operator running cmd/admin.
// So enforcement is a deployment switch, PLAN_ENFORCEMENT, off by default;
// with it off nothing ever lapses, and the trial dates are kept only as a
// record for the day billing arrives.
//
// When enforcement is on, a lapsed account goes read-only, never dark. A
// trainer's client list and books are theirs; locking them out of their own
// records over a missed payment would be both unkind and, for a
// VAT-registered business that must keep them, a problem. Reads and exports
// keep working, and writes are refused with a 402 the app explains.
package subscription

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Plan is where a practice stands with the one plan: trying it, or paying
// for it. Both include everything.
type Plan string

const (
	PlanTrial Plan = "trial"
	PlanPro   Plan = "pro"
)

// Valid reports whether p is a known plan. "starter", a capped tier origin
// once had, is gone: migration 20260930090000 moved its practices to "pro".
func (p Plan) Valid() bool { return p == PlanTrial || p == PlanPro }

// Status is where a paid plan stands.
type Status string

const (
	StatusActive Status = "active"
	// StatusPastDue is a failed renewal in its grace period: still fully
	// usable, so a declined card does not stop Monday's sessions being marked.
	StatusPastDue   Status = "past_due"
	StatusCancelled Status = "cancelled"
)

// Valid reports whether s is a known status.
func (s Status) Valid() bool { return s == StatusActive || s == StatusPastDue || s == StatusCancelled }

// TrialLength is how long a new practice's trial is recorded as running.
// It only ends anything when enforcement is on.
const TrialLength = 14 * 24 * time.Hour

// State is a practice's plan as stored.
type State struct {
	Plan              Plan
	Status            Status
	TrialEndsAt       *time.Time
	RenewsOn          *time.Time
	CancelAtPeriodEnd bool
}

// FromPrincipal reads the plan the caller's access token was minted with.
//
// Up to one access-token lifetime stale, which is right for the route guard:
// a plan change applies at the next refresh.
func FromPrincipal(p tenancy.Principal) State {
	return State{Plan: Plan(p.Plan), Status: Status(p.PlanStatus), TrialEndsAt: p.TrialEndsAt}
}

// Lapsed reports whether the plan's state has run out. Whether that locks
// anything is the enforcement switch's business, not this method's.
func (s State) Lapsed(now time.Time) bool {
	switch {
	case s.Plan == PlanTrial:
		return s.TrialEndsAt == nil || !now.Before(*s.TrialEndsAt)
	case s.Status == StatusCancelled:
		return true
	case s.CancelAtPeriodEnd && s.RenewsOn != nil:
		// The period runs to the end of its renewal day.
		return !now.Before(s.RenewsOn.AddDate(0, 0, 1))
	}
	return false
}

// Load reads the tenant's plan inside its transaction.
func Load(ctx context.Context, tx pgx.Tx, tenantID ids.ID) (State, error) {
	var (
		s        State
		plan     string
		status   string
		renewsOn *time.Time
	)
	if err := tx.QueryRow(ctx,
		`SELECT plan, plan_status, trial_ends_at, plan_renews_on, cancel_at_period_end
		   FROM tenants WHERE id = $1`, tenantID,
	).Scan(&plan, &status, &s.TrialEndsAt, &renewsOn, &s.CancelAtPeriodEnd); err != nil {
		return State{}, errs.Internal(err, "load plan")
	}
	s.Plan, s.Status, s.RenewsOn = Plan(plan), Status(status), renewsOn
	return s, nil
}

// Summary is what a plan screen would show.
type Summary struct {
	Plan              Plan       `json:"plan"`
	Status            Status     `json:"status"`
	TrialEndsAt       *time.Time `json:"trial_ends_at"`
	TrialDaysLeft     *int       `json:"trial_days_left"`
	RenewsOn          *string    `json:"renews_on"`
	CancelAtPeriodEnd bool       `json:"cancel_at_period_end"`
	// Enforced says whether this deployment locks a lapsed account. While it
	// is false nothing counts down and nothing lapses, so an app has nothing
	// to warn about and nothing to sell.
	Enforced bool `json:"enforced"`
	// Lapsed is true only when the account is read-only right now.
	Lapsed bool `json:"lapsed"`
}

// Summarise reports the plan as it applies under the enforcement switch.
func Summarise(ctx context.Context, tx pgx.Tx, tenantID ids.ID, now time.Time, enforced bool) (Summary, error) {
	state, err := Load(ctx, tx, tenantID)
	if err != nil {
		return Summary{}, err
	}
	out := Summary{
		Plan:              state.Plan,
		Status:            state.Status,
		TrialEndsAt:       state.TrialEndsAt,
		CancelAtPeriodEnd: state.CancelAtPeriodEnd,
		Enforced:          enforced,
		Lapsed:            enforced && state.Lapsed(now),
	}
	if state.RenewsOn != nil {
		on := state.RenewsOn.Format("2006-01-02")
		out.RenewsOn = &on
	}
	// A countdown to nothing would only worry the trainer.
	if enforced && state.Plan == PlanTrial && state.TrialEndsAt != nil {
		// Whole days, rounded up: "1 day left" on the last afternoon, not 0.
		left := int((state.TrialEndsAt.Sub(now) + 24*time.Hour - time.Nanosecond) / (24 * time.Hour))
		if left < 0 {
			left = 0
		}
		out.TrialDaysLeft = &left
	}
	return out, nil
}

// SetCancelAtPeriodEnd records the owner's choice to stop, or not, at the
// end of the current period.
func SetCancelAtPeriodEnd(ctx context.Context, tx pgx.Tx, tenantID ids.ID, cancel bool) error {
	if _, err := tx.Exec(ctx,
		`UPDATE tenants SET cancel_at_period_end = $2 WHERE id = $1`, tenantID, cancel); err != nil {
		return errs.Internal(err, "update cancellation")
	}
	return nil
}

// Change is a plan change from outside the product: the admin CLI today, a
// payment provider's webhook later.
type Change struct {
	Plan        *Plan
	Status      *Status
	TrialEndsAt *time.Time
	RenewsOn    *time.Time
}

// Apply writes a plan change to a tenant.
func Apply(ctx context.Context, tx pgx.Tx, tenantID ids.ID, c Change) error {
	if c.Plan != nil && !c.Plan.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown plan %q", *c.Plan)
	}
	if c.Status != nil && !c.Status.Valid() {
		return errs.Invalid(errs.CodeValidation, "unknown status %q", *c.Status)
	}
	tag, err := tx.Exec(ctx, `
		UPDATE tenants SET
			plan           = COALESCE($2, plan),
			plan_status    = COALESCE($3, plan_status),
			trial_ends_at  = COALESCE($4, trial_ends_at),
			plan_renews_on = COALESCE($5::date, plan_renews_on),
			-- A new paid period is a fresh decision about cancelling.
			cancel_at_period_end = CASE WHEN $5::date IS NULL THEN cancel_at_period_end ELSE false END
		 WHERE id = $1`,
		tenantID, (*string)(c.Plan), (*string)(c.Status), c.TrialEndsAt, c.RenewsOn)
	if err != nil {
		return errs.Internal(err, "apply plan change")
	}
	if tag.RowsAffected() == 0 {
		return errs.NotFound("no such tenant")
	}
	return nil
}

// Provider is where a payment provider will plug in: it turns its webhook
// into a Change for the tenant it names. No implementation exists yet; the
// interface marks the seam so the columns above stay the one source of truth.
type Provider interface {
	HandleWebhook(ctx context.Context, payload []byte, signature string) (tenantID ids.ID, change Change, err error)
}
