package billing

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// RecurringRoutes returns the repeating-invoice endpoints.
func (h *Handler) RecurringRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", h.listRecurring)
	r.Post("/", h.createRecurring)
	r.Route("/{recurringID}", func(i chi.Router) {
		i.Get("/", h.getRecurring)
		i.Put("/", h.saveRecurring)
		i.Delete("/", h.deleteRecurring)
		i.Post("/pause", h.pauseRecurring(true))
		i.Post("/resume", h.pauseRecurring(false))
	})
	return r
}

// RecurringRequest is a repeating invoice as it arrives, over REST or the
// sync outbox. The two share it so that one saved offline means exactly what
// one saved online means.
type RecurringRequest struct {
	ID              *ids.ID         `json:"id"`
	ClientID        ids.ID          `json:"client_id"`
	Lines           []RecurringLine `json:"lines"`
	Notes           string          `json:"notes"`
	Cadence         Cadence         `json:"cadence"`
	Every           int             `json:"every"`
	StartsOn        dates.Date      `json:"starts_on"`
	EndsOn          *dates.Date     `json:"ends_on"`
	AutoIssue       bool            `json:"auto_issue"`
	DueDays         *int            `json:"due_days"`
	PaymentMethodID *ids.ID         `json:"payment_method_id"`
}

// Input converts the request to the service's input.
func (r RecurringRequest) Input() RecurringInput {
	return RecurringInput{
		ID: r.ID, ClientID: r.ClientID, Lines: r.Lines, Notes: r.Notes, Cadence: r.Cadence, Every: r.Every,
		StartsOn: r.StartsOn.Time(), EndsOn: r.EndsOn.TimePtr(), AutoIssue: r.AutoIssue,
		DueDays: r.DueDays, PaymentMethodID: r.PaymentMethodID,
	}
}

func (h *Handler) listRecurring(w http.ResponseWriter, r *http.Request) {
	var clientID *ids.ID
	if raw := r.URL.Query().Get("client_id"); raw != "" {
		id, err := ids.Parse(raw)
		if err != nil {
			httpx.Error(w, r, errs.Invalid(errs.CodeValidation, "client_id is not a valid identifier"))
			return
		}
		clientID = &id
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		list, err := h.svc.ListRecurring(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"recurring_invoices": list})
		return nil
	})
}

func (h *Handler) getRecurring(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "recurringID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		out, err := h.svc.GetRecurring(r.Context(), tx, id)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, out)
		return nil
	})
}

func (h *Handler) createRecurring(w http.ResponseWriter, r *http.Request) {
	h.putRecurring(w, r, http.StatusCreated, nil)
}

func (h *Handler) saveRecurring(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "recurringID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.putRecurring(w, r, http.StatusOK, &id)
}

func (h *Handler) putRecurring(w http.ResponseWriter, r *http.Request, status int, id *ids.ID) {
	var req RecurringRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	if id != nil {
		req.ID = id
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		out, err := h.svc.SaveRecurring(r.Context(), tx, tenantID, actor(r), req.Input())
		if err != nil {
			return err
		}
		httpx.JSON(w, r, status, out)
		return nil
	})
}

func (h *Handler) deleteRecurring(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "recurringID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		if err := h.svc.DeleteRecurring(r.Context(), tx, id); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

func (h *Handler) pauseRecurring(paused bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathID(r, "recurringID")
		if err != nil {
			httpx.Error(w, r, err)
			return
		}
		h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
			out, err := h.svc.PauseRecurring(r.Context(), tx, tenantID, id, paused)
			if err != nil {
				return err
			}
			httpx.JSON(w, r, http.StatusOK, out)
			return nil
		})
	}
}
