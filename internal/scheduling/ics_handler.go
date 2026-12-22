package scheduling

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// RegisterFeed adds the calendar address to the settings. The owner's alone:
// it opens the whole practice's diary to whoever holds it.
func (h *Handler) RegisterFeed(r chi.Router) {
	r.Get("/settings/calendar-feed", h.calendarFeed)
	r.Post("/settings/calendar-feed", h.newCalendarFeed)
	r.Delete("/settings/calendar-feed", h.closeCalendarFeed)
}

// RegisterPublicFeed adds the address a calendar app reads.
func (h *Handler) RegisterPublicFeed(r chi.Router) {
	r.Get("/calendar/{token}.ics", h.publicCalendar)
}

func (h *Handler) calendarFeed(w http.ResponseWriter, r *http.Request) {
	h.answerFeed(w, r, http.StatusOK, func(tx pgx.Tx, _ tenancy.Principal) (Feed, error) {
		return h.svc.CalendarFeed(r.Context(), tx)
	})
}

func (h *Handler) newCalendarFeed(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IncludeClientNames bool `json:"include_client_names"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.answerFeed(w, r, http.StatusCreated, func(tx pgx.Tx, p tenancy.Principal) (Feed, error) {
		return h.svc.NewCalendarFeed(r.Context(), tx, p.TenantID, &p.SubjectID, req.IncludeClientNames, h.baseURL)
	})
}

func (h *Handler) closeCalendarFeed(w http.ResponseWriter, r *http.Request) {
	h.answerFeed(w, r, http.StatusOK, func(tx pgx.Tx, _ tenancy.Principal) (Feed, error) {
		return Feed{}, h.svc.CloseCalendarFeed(r.Context(), tx)
	})
}

// answerFeed answers only once the change has committed, so that an address
// is never handed over before it works.
func (h *Handler) answerFeed(w http.ResponseWriter, r *http.Request, status int, fn func(tx pgx.Tx, p tenancy.Principal) (Feed, error)) {
	principal, err := tenancy.RequireOwner(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var out Feed
	if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
		out, err = fn(tx, principal)
		return err
	}); err != nil {
		httpx.Error(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store, private")
	httpx.JSON(w, r, status, out)
}

func (h *Handler) publicCalendar(w http.ResponseWriter, r *http.Request) {
	body, err := h.svc.OpenCalendarFeed(r.Context(), h.pool, chi.URLParam(r, "token"))
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	sum := sha256.Sum256([]byte(body))
	etag := `"` + hex.EncodeToString(sum[:16]) + `"`
	w.Header().Set("ETag", etag)
	// Private: a shared cache between here and the calendar app must not keep
	// one practice's diary.
	w.Header().Set("Cache-Control", "private, max-age=900")
	if match := r.Header.Get("If-None-Match"); strings.Contains(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `inline; filename="calendar.ics"`)
	_, _ = w.Write([]byte(body))
}
