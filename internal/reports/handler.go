package reports

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler exposes the reports.
type Handler struct {
	svc  *Service
	pool *db.Pool
}

// NewHandler builds the reports handler.
func NewHandler(svc *Service, pool *db.Pool) *Handler {
	return &Handler{svc: svc, pool: pool}
}

// Routes returns /v1/reports. Trainer-only: it is the whole of the books.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/profit-and-loss", h.serve(h.profitAndLoss))
	r.Get("/trial-balance", h.serve(h.trialBalance))
	r.Get("/receivables", h.serve(h.receivables))
	r.Get("/cash", h.serve(h.cash))
	r.Get("/overview", h.serve(h.overview))
	return r
}

// serve runs one report in one transaction, so its figures agree with each
// other even while payments are being recorded.
func (h *Handler) serve(build func(r *http.Request, tx pgx.Tx, practice Practice) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		principal, err := tenancy.RequireTrainer(r.Context())
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		var body any
		if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
			practice, err := LoadPractice(r.Context(), tx, principal.TenantID, h.svc.clock.Now())
			if err != nil {
				return err
			}
			body, err = build(r, tx, practice)
			return err
		}); err != nil {
			httpx.Error(w, r, err)
			return
		}
		httpx.JSON(w, r, http.StatusOK, body)
	}
}

func (h *Handler) profitAndLoss(r *http.Request, tx pgx.Tx, practice Practice) (any, error) {
	period, err := ParsePeriod(r.URL.Query().Get("from"), r.URL.Query().Get("to"), practice)
	if err != nil {
		return nil, err
	}
	return h.svc.ProfitAndLoss(r.Context(), tx, practice, period)
}

func (h *Handler) trialBalance(r *http.Request, tx pgx.Tx, practice Practice) (any, error) {
	asOf := practice.Today
	if raw := r.URL.Query().Get("as_of"); raw != "" {
		d, err := dates.Parse(raw)
		if err != nil {
			return nil, errs.Invalid(errs.CodeValidation, "as_of is not a date").
				WithField("as_of", "must be YYYY-MM-DD")
		}
		asOf = d.Time()
	}
	return h.svc.TrialBalance(r.Context(), tx, practice, asOf)
}

func (h *Handler) receivables(r *http.Request, tx pgx.Tx, practice Practice) (any, error) {
	return h.svc.billing.ReceivablesDetail(r.Context(), tx, practice.Currency)
}

func (h *Handler) cash(r *http.Request, tx pgx.Tx, practice Practice) (any, error) {
	period, err := ParsePeriod(r.URL.Query().Get("from"), r.URL.Query().Get("to"), practice)
	if err != nil {
		return nil, err
	}
	return h.svc.CashCollected(r.Context(), tx, practice, period)
}

func (h *Handler) overview(r *http.Request, tx pgx.Tx, practice Practice) (any, error) {
	months := 6
	if raw := r.URL.Query().Get("months"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil {
			return nil, errs.Invalid(errs.CodeValidation, "months is not a number").
				WithField("months", "must be between 1 and 24")
		}
		months = n
	}
	return h.svc.Overview(r.Context(), tx, practice, months)
}
