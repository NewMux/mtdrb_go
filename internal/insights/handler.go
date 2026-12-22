package insights

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// defaultMonths is the period when none is asked for.
const defaultMonths = 6

// Handler exposes the insights.
type Handler struct {
	svc  *Service
	pool *db.Pool
}

// NewHandler builds the insights handler.
func NewHandler(svc *Service, pool *db.Pool) *Handler {
	return &Handler{svc: svc, pool: pool}
}

// Routes returns /v1/insights. Trainer-only: it carries revenue.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", h.get)
	return r
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	principal, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	months := defaultMonths
	if raw := r.URL.Query().Get("months"); raw != "" {
		if months, err = strconv.Atoi(raw); err != nil {
			httpx.Error(w, r, errs.Invalid(errs.CodeValidation, "months must be a whole number").
				WithField("months", "must be a whole number"))
			return
		}
	}
	var out Insights
	if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
		out, err = h.svc.Report(r.Context(), tx, principal.TenantID, months)
		return err
	}); err != nil {
		httpx.Error(w, r, err)
		return
	}
	httpx.JSON(w, r, http.StatusOK, out)
}
