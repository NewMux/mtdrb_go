package jobs

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/billing"
	"github.com/NewMux/mtdrb_go/internal/subscription"
)

// RecurringInvoices makes the invoices that repeat, at six in the practice's
// own morning: late enough to be the right day, early enough to be waiting
// when the trainer picks up the phone. enforcePlans is the same switch the API
// is given; where a lapsed plan is read-only there, nothing is written here.
func RecurringInvoices(b *billing.Service, enforcePlans bool) Job {
	return Daily{
		JobName: "recurring_invoices",
		At:      6 * time.Hour,
		Do: func(ctx context.Context, tx pgx.Tx, t Tenant, now time.Time) (int, error) {
			active := true
			if enforcePlans {
				plan, err := subscription.Load(ctx, tx, t.ID)
				if err != nil {
					return 0, err
				}
				active = !plan.Lapsed(now)
			}
			return b.RunRecurring(ctx, tx, t.ID, t.Today(now), active)
		},
	}
}
