// Package app wires CoachPulse together.
//
// The same graph of services is needed by the API, the worker, the admin
// command, the demo recorder and the HTTP integration harness. Before this
// package each of them built it by hand, and they had already drifted: the
// harness never wired the dashboard, so the dashboard had no HTTP-level test.
// A service added here reaches every entrypoint at once.
package app

import (
	"time"

	"github.com/NewMux/mtdrb_go/internal/api"
	"github.com/NewMux/mtdrb_go/internal/auth"
	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/catalog"
	"github.com/NewMux/mtdrb_go/internal/crm"
	"github.com/NewMux/mtdrb_go/internal/dashboard"
	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/erasure"
	"github.com/NewMux/mtdrb_go/internal/expenses"
	"github.com/NewMux/mtdrb_go/internal/exports"
	"github.com/NewMux/mtdrb_go/internal/insights"
	"github.com/NewMux/mtdrb_go/internal/jobs"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/mail"
	"github.com/NewMux/mtdrb_go/internal/media"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/programming"
	"github.com/NewMux/mtdrb_go/internal/reports"
	"github.com/NewMux/mtdrb_go/internal/scheduling"
	"github.com/NewMux/mtdrb_go/internal/settings"
	"github.com/NewMux/mtdrb_go/internal/shares"
	"github.com/NewMux/mtdrb_go/internal/subscription"
	"github.com/NewMux/mtdrb_go/internal/sync"
)

// Options are the few things that differ between entrypoints.
type Options struct {
	Pool  *db.Pool
	Clock clock.Clock

	JWTSigningKey   []byte
	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration
	// Argon2 is lowered by tests; production uses auth.DefaultArgon2Params.
	Argon2 auth.Argon2Params

	// ColumnKey encrypts the handful of columns ADR 0003 names.
	ColumnKey []byte

	// Presigner may be nil for entrypoints that never touch media, such as
	// the worker. The API always supplies one.
	Presigner  media.Presigner
	PresignTTL time.Duration

	// PublicBaseURL prefixes share links.
	PublicBaseURL string

	// Mailer sends password-reset links; nil drops them. AppURL is where
	// those links point.
	Mailer mail.Sender
	AppURL string
	// SecureCookies is the auth transport's environment switch; see
	// auth.HandlerOptions.
	SecureCookies bool
	// PurgeAfter is how long a deleted practice waits before the worker
	// removes it. Zero means auth.DefaultPurgeAfter.
	PurgeAfter time.Duration
	// Storage removes a purged practice's files. Nil in entrypoints with no
	// object storage; the purge then refuses a practice that has files.
	Storage jobs.Storage
	// PlanEnforcement is config.Config's switch of the same name: whether a
	// lapsed plan locks writes.
	PlanEnforcement bool
}

// Services is every domain service, built once.
type Services struct {
	Pool   *db.Pool
	Clock  clock.Clock
	Issuer *auth.TokenIssuer

	Ledger      *ledger.Service
	Programming *programming.Service
	Auth        *auth.Service
	CRM         *crm.Service
	Media       *media.Service
	Billing     *billing.Service
	Expenses    *expenses.Service
	Reports     *reports.Service
	Scheduling  *scheduling.Service
	Sync        *sync.Service
	Dashboard   *dashboard.Service
	Insights    *insights.Service
	Shares      *shares.Service

	publicBaseURL string
	authOptions   auth.HandlerOptions
	purgeAfter    time.Duration
	enforcePlans  bool
	storage       jobs.Storage
}

// New builds the service graph.
func New(o Options) *Services {
	wall := o.Clock
	if wall == nil {
		wall = clock.System{}
	}
	argon := o.Argon2
	if argon == (auth.Argon2Params{}) {
		argon = auth.DefaultArgon2Params()
	}

	if o.PurgeAfter <= 0 {
		// Zero would purge a practice the moment it was deleted.
		o.PurgeAfter = auth.DefaultPurgeAfter
	}
	s := &Services{
		Pool: o.Pool, Clock: wall, publicBaseURL: o.PublicBaseURL,
		purgeAfter: o.PurgeAfter, storage: o.Storage, enforcePlans: o.PlanEnforcement,
		authOptions: auth.HandlerOptions{SecureCookies: o.SecureCookies},
	}
	s.Issuer = auth.NewTokenIssuer(o.JWTSigningKey, o.AccessTokenTTL, o.RefreshTokenTTL, wall)

	// Signup provisions the tenant's chart of accounts in the same
	// transaction that creates the tenant: a tenant that cannot post is not a
	// usable one. The same transaction seeds what a new trainer needs on day
	// one: an exercise library to build from and session types to book. So
	// Billing and Scheduling are built before Auth, which seeds through them.
	s.Ledger = ledger.NewService(wall)
	s.Programming = programming.NewService(wall)
	s.Billing = billing.NewService(s.Ledger, wall)
	s.Expenses = expenses.NewService(s.Ledger, wall)
	s.Reports = reports.NewService(s.Billing, s.Ledger, wall)
	s.Scheduling = scheduling.NewService(s.Billing, s.Ledger, wall)
	s.Auth = auth.NewService(o.Pool, s.Issuer, s.Ledger,
		auth.LibrarySeeders{s.Programming, s.Scheduling}, wall, argon).
		WithSecurity(auth.Security{ColumnKey: o.ColumnKey, Mailer: o.Mailer, AppURL: o.AppURL, PurgeAfter: o.PurgeAfter})

	s.CRM = crm.NewService(wall, o.ColumnKey)
	if o.Presigner != nil {
		s.Media = media.NewService(o.Presigner, wall, o.PresignTTL)
	}
	s.Sync = sync.NewService(wall)
	s.Dashboard = dashboard.NewService(s.Billing, s.Ledger, wall)
	s.Insights = insights.NewService(s.Ledger, wall)
	s.Shares = shares.NewService(wall)
	return s
}

// Jobs is every scheduled job, for the worker. Order is the order they run
// in within a tick.
func (s *Services) Jobs() []jobs.Job {
	return []jobs.Job{
		jobs.PackageExpiry(s.Billing),
		jobs.RecurringInvoices(s.Billing, s.enforcePlans),
		jobs.Housekeeping(),
		jobs.AccountPurge(s.purgeAfter, s.storage),
	}
}

// Handlers assembles the HTTP handlers the router mounts.
func (s *Services) Handlers() api.Deps {
	pool := s.Pool
	deps := api.Deps{
		Auth:            auth.NewHandler(s.Auth, s.authOptions),
		Settings:        settings.NewHandler(pool, s.Clock),
		Catalog:         catalog.NewHandler(pool, s.Clock),
		Subscription:    subscription.NewHandler(pool, s.Clock, s.enforcePlans),
		Clock:           s.Clock,
		PlanEnforcement: s.enforcePlans,
		CRM:             crm.NewHandler(s.CRM, pool),
		Scheduling:      scheduling.NewHandler(s.Scheduling, s.Billing, pool, s.publicBaseURL),
		Billing:         billing.NewHandler(s.Billing, pool, s.publicBaseURL),
		Expenses:        expenses.NewHandler(s.Expenses, pool),
		Reports:         reports.NewHandler(s.Reports, pool),
		Exports:         exports.NewHandler(pool, s.Clock),
		Programming:     programming.NewHandler(s.Programming, pool),
		Sync: sync.NewHandler(s.Sync, pool, sync.Dependencies{
			CRM:         s.CRM,
			Scheduling:  s.Scheduling,
			Billing:     s.Billing,
			Expenses:    s.Expenses,
			Programming: s.Programming,
		}),
		Dashboard:   dashboard.NewHandler(s.Dashboard, pool),
		Insights:    insights.NewHandler(s.Insights, pool),
		Shares:      shares.NewHandler(s.Shares, pool, s.publicBaseURL),
		TokenIssuer: s.Issuer,
	}
	if s.Media != nil {
		deps.Media = media.NewHandler(s.Media, pool)
		deps.Billing.WithLogo(s.Media.LogoURL)
		deps.Erasure = erasure.NewHandler(erasure.NewService(s.Media, s.Clock), pool)
	}
	return deps
}
