package shares

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler exposes share links to the trainer, and their pages to anyone
// holding one.
type Handler struct {
	svc     *Service
	pool    *db.Pool
	baseURL string
}

// NewHandler builds the shares handler. baseURL prefixes the links it mints.
func NewHandler(svc *Service, pool *db.Pool, baseURL string) *Handler {
	return &Handler{svc: svc, pool: pool, baseURL: baseURL}
}

// RegisterTrainer adds the routes that make and list links. They sit under
// /workouts and /clients, whose subtrees belong to other packages, so they are
// registered one by one rather than mounted.
//
// Deliberately not idempotent-keyed: the replay table would keep the response,
// and with it the token in plain text. Sending twice is harmless anyway, since
// the second link replaces the first.
func (h *Handler) RegisterTrainer(r chi.Router) {
	r.Post("/workouts/{workoutID}/share", h.shareWorkout)
	r.Post("/clients/{clientID}/progress-report/share", h.shareReport)
	r.Get("/clients/{clientID}/share-links", h.list)
}

// RegisterRevoke adds the route that closes a link. Kept apart because it must
// work on a lapsed plan: a trainer who stopped paying can still take back a
// page about their client.
func (h *Handler) RegisterRevoke(r chi.Router) {
	r.Delete("/share-links/{linkID}", h.revoke)
}

// RegisterPublic adds the pages themselves, outside authentication.
func (h *Handler) RegisterPublic(r chi.Router) {
	r.Get("/workouts/{token}", h.publicRecap)
	r.Get("/reports/{token}", h.publicReport)
}

func pathID(r *http.Request, name string) (ids.ID, error) {
	id, err := ids.Parse(chi.URLParam(r, name))
	if err != nil {
		return ids.Nil, errs.Invalid(errs.CodeValidation, "%s is not a valid identifier", name)
	}
	return id, nil
}

func (h *Handler) shareWorkout(w http.ResponseWriter, r *http.Request) {
	workoutID, err := pathID(r, "workoutID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		Message         string `json:"message"`
		IncludeNotes    bool   `json:"include_notes"`
		DurationMinutes *int   `json:"duration_minutes"`
		Units           Units  `json:"units"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	var link NewLink
	h.respond(w, r, http.StatusCreated, &link, func(tx pgx.Tx, p tenancy.Principal) error {
		var err error
		link, err = h.svc.ShareWorkout(r.Context(), tx, p.TenantID, &p.SubjectID, workoutID, RecapInput{
			Message: req.Message, IncludeNotes: req.IncludeNotes, DurationMinutes: req.DurationMinutes,
			Units: unitsOr(req.Units),
		}, h.baseURL)
		return err
	})
}

func (h *Handler) shareReport(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		Month               *dates.Date `json:"month"`
		Message             string      `json:"message"`
		IncludeMeasurements *bool       `json:"include_measurements"`
		Units               Units       `json:"units"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	if req.Month == nil || req.Month.IsZero() {
		httpx.Error(w, r, errs.Invalid(errs.CodeValidation, "say which month to report").
			WithField("month", "is required"))
		return
	}
	var link NewLink
	h.respond(w, r, http.StatusCreated, &link, func(tx pgx.Tx, p tenancy.Principal) error {
		var err error
		link, err = h.svc.ShareReport(r.Context(), tx, p.TenantID, &p.SubjectID, clientID, ReportInput{
			Month: req.Month.Time(), Message: req.Message, Units: unitsOr(req.Units),
			IncludeMeasurements: req.IncludeMeasurements == nil || *req.IncludeMeasurements,
		}, h.baseURL)
		return err
	})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var body struct {
		ShareLinks []Link `json:"share_links"`
	}
	h.respond(w, r, http.StatusOK, &body, func(tx pgx.Tx, _ tenancy.Principal) error {
		var err error
		body.ShareLinks, err = h.svc.List(r.Context(), tx, clientID)
		return err
	})
}

func (h *Handler) revoke(w http.ResponseWriter, r *http.Request) {
	linkID, err := pathID(r, "linkID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.respond(w, r, http.StatusNoContent, nil, func(tx pgx.Tx, _ tenancy.Principal) error {
		return h.svc.Revoke(r.Context(), tx, linkID)
	})
}

// respond runs fn and answers only once it has committed: a link must not
// reach the trainer before it exists.
func (h *Handler) respond(w http.ResponseWriter, r *http.Request, status int, body any, fn func(tx pgx.Tx, p tenancy.Principal) error) {
	principal, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
		return fn(tx, principal)
	}); err != nil {
		httpx.Error(w, r, err)
		return
	}
	// The answer carries a secret address; no cache should keep it.
	w.Header().Set("Cache-Control", "no-store, private")
	httpx.JSON(w, r, status, body)
}

func unitsOr(u Units) Units {
	if u == "" {
		return Kilograms
	}
	return u
}

func (h *Handler) publicRecap(w http.ResponseWriter, r *http.Request) {
	var recap Recap
	lang, err := h.svc.Open(r.Context(), h.pool, KindWorkout, chi.URLParam(r, "token"), &recap)
	answer(w, r, lang, "recap", recap, err)
}

func (h *Handler) publicReport(w http.ResponseWriter, r *http.Request) {
	var report Report
	lang, err := h.svc.Open(r.Context(), h.pool, KindReport, chi.URLParam(r, "token"), &report)
	answer(w, r, lang, "report", report, err)
}

// answer serves a page to a browser and the same data to anything asking for
// JSON, as the shared invoice does.
func answer(w http.ResponseWriter, r *http.Request, lang pagelang.Lang, page string, data any, err error) {
	privatePage(w)
	asJSON := strings.Contains(r.Header.Get("Accept"), "json")
	switch {
	case err != nil && !asJSON && errs.KindOf(err) == errs.KindNotFound:
		// Whoever tapped this is a client, not a developer.
		render(w, r, http.StatusNotFound, pagelang.Asked(r.Header.Get("Accept-Language")), "gone", nil)
	case err != nil:
		httpx.Error(w, r, err)
	case asJSON:
		httpx.JSON(w, r, http.StatusOK, data)
	default:
		render(w, r, http.StatusOK, lang, page, data)
	}
}
