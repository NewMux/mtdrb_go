package expenses

import (
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/ledger"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler exposes expenses and their categories.
type Handler struct {
	svc    *Service
	ledger *ledger.Service
	pool   *db.Pool
}

// NewHandler builds the expenses handler.
func NewHandler(svc *Service, pool *db.Pool) *Handler {
	return &Handler{svc: svc, ledger: svc.ledger, pool: pool}
}

// Routes returns /v1/expenses.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", h.list)
	r.Post("/", h.record)
	r.Get("/{expenseID}", h.get)
	r.Post("/{expenseID}/void", h.void)
	r.Put("/{expenseID}/receipt", h.attachReceipt)
	return r
}

// CategoryRoutes returns /v1/expense-categories.
func (h *Handler) CategoryRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", h.listCategories)
	r.Post("/", h.createCategory)
	return r
}

func (h *Handler) withTenant(w http.ResponseWriter, r *http.Request, fn func(tx pgx.Tx, p tenancy.Principal) error) {
	p, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if err := h.pool.InTenantTx(r.Context(), p.TenantID, func(tx pgx.Tx) error {
		return fn(tx, p)
	}); err != nil {
		httpx.Error(w, r, err)
	}
}

func pathID(r *http.Request) (ids.ID, error) {
	id, err := ids.Parse(chi.URLParam(r, "expenseID"))
	if err != nil {
		return ids.Nil, errs.Invalid(errs.CodeValidation, "expenseID is not a valid identifier")
	}
	return id, nil
}

func queryDate(r *http.Request, name string) (time.Time, error) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return time.Time{}, nil
	}
	d, err := dates.Parse(raw)
	if err != nil {
		return time.Time{}, errs.Invalid(errs.CodeValidation, "%s is not a date", name).
			WithField(name, "must be YYYY-MM-DD")
	}
	return d.Time(), nil
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := Filter{Category: ledger.Slug(q.Get("category"))}
	// A number that does not parse is zero, which List reads as its default.
	filter.Limit, _ = strconv.Atoi(q.Get("limit"))
	filter.Offset, _ = strconv.Atoi(q.Get("offset"))
	var err error
	if filter.From, err = queryDate(r, "from"); err == nil {
		filter.To, err = queryDate(r, "to")
	}
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ tenancy.Principal) error {
		list, err := h.svc.List(r.Context(), tx, filter)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"expenses": list})
		return nil
	})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ tenancy.Principal) error {
		expense, err := h.svc.Get(r.Context(), tx, id)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, expense)
		return nil
	})
}

// RecordRequest is an expense as a device sends it, over REST or as an
// expense.record operation: one shape, so the two cannot drift.
type RecordRequest struct {
	ID             *ids.ID           `json:"id"`
	SpentOn        *dates.Date       `json:"spent_on"`
	AmountMinor    int64             `json:"amount_minor"`
	Currency       string            `json:"currency"`
	Category       ledger.Slug       `json:"category"`
	Instrument     ledger.Instrument `json:"instrument"`
	Vendor         string            `json:"vendor"`
	Notes          string            `json:"notes"`
	ReceiptMediaID *ids.ID           `json:"receipt_media_id"`
}

// ToInput converts the wire shape to the service's.
func (q RecordRequest) ToInput(by *ids.ID) RecordInput {
	return RecordInput{
		ID: q.ID, SpentOn: q.SpentOn.OrElse(time.Time{}), Amount: q.AmountMinor, Currency: q.Currency,
		Category: q.Category, Instrument: q.Instrument, Vendor: q.Vendor, Notes: q.Notes,
		ReceiptMediaID: q.ReceiptMediaID, By: by,
	}
}

func (h *Handler) record(w http.ResponseWriter, r *http.Request) {
	var req RecordRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, p tenancy.Principal) error {
		expense, err := h.svc.Record(r.Context(), tx, p.TenantID, req.ToInput(&p.SubjectID))
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, expense)
		return nil
	})
}

func (h *Handler) void(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, p tenancy.Principal) error {
		expense, err := h.svc.Void(r.Context(), tx, id, req.Reason, &p.SubjectID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, expense)
		return nil
	})
}

func (h *Handler) attachReceipt(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		MediaID *ids.ID `json:"media_id"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ tenancy.Principal) error {
		expense, err := h.svc.AttachReceipt(r.Context(), tx, id, req.MediaID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, expense)
		return nil
	})
}

func (h *Handler) listCategories(w http.ResponseWriter, r *http.Request) {
	h.withTenant(w, r, func(tx pgx.Tx, _ tenancy.Principal) error {
		list, err := h.ledger.ExpenseAccounts(r.Context(), tx)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"categories": list})
		return nil
	})
}

func (h *Handler) createCategory(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID   *ids.ID `json:"id"`
		Name string  `json:"name"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, p tenancy.Principal) error {
		category, err := h.ledger.CreateExpenseAccount(r.Context(), tx, p.TenantID, req.ID, req.Name)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, category)
		return nil
	})
}
