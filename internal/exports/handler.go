package exports

import (
	"fmt"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/reports"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler serves the CSV exports.
type Handler struct {
	pool  *db.Pool
	clock clock.Clock
}

// NewHandler builds the exports handler.
func NewHandler(pool *db.Pool, c clock.Clock) *Handler {
	if c == nil {
		c = clock.System{}
	}
	return &Handler{pool: pool, clock: c}
}

// Routes returns /v1/exports. One explicit route per file, so the published
// contract lists exactly what can be asked for.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/journal.csv", h.export("journal"))
	r.Get("/invoices.csv", h.export("invoices"))
	r.Get("/payments.csv", h.export("payments"))
	r.Get("/expenses.csv", h.export("expenses"))
	r.Get("/sessions.csv", h.export("sessions"))
	return r
}

func (h *Handler) export(kind string) http.HandlerFunc {
	write := kinds[kind]
	return func(w http.ResponseWriter, r *http.Request) {
		principal, err := tenancy.RequireTrainer(r.Context())
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		var body []byte
		var period reports.Period
		if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
			practice, err := reports.LoadPractice(r.Context(), tx, principal.TenantID, h.clock.Now())
			if err != nil {
				return err
			}
			if period, err = reports.ParsePeriod(r.URL.Query().Get("from"), r.URL.Query().Get("to"), practice); err != nil {
				return err
			}
			body, err = write(r.Context(), tx, practice, period)
			return err
		}); err != nil {
			httpx.Error(w, r, err)
			return
		}

		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="coachpulse-%s-%s-to-%s.csv"`,
			kind, dates.Of(period.From), dates.Of(period.To)))
		// The books, by name and amount: nothing between here and the trainer
		// should keep a copy.
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		if _, err := w.Write(body); err != nil {
			slog.WarnContext(r.Context(), "export not delivered", slog.String("kind", kind), slog.Any("error", err))
		}
	}
}
