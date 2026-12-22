package erasure

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler exposes the erasure endpoint.
type Handler struct {
	svc  *Service
	pool *db.Pool
}

// NewHandler builds the erasure handler.
func NewHandler(svc *Service, pool *db.Pool) *Handler {
	return &Handler{svc: svc, pool: pool}
}

// Register adds the route. It sits outside the lapsed-plan guard: a trainer
// who has stopped paying can still be asked to forget someone, and has to be
// able to. It is not a sync operation, because "erased" must mean erased and
// not queued.
func (h *Handler) Register(r chi.Router) {
	r.Post("/clients/{clientID}/erase", h.erase)
}

func (h *Handler) erase(w http.ResponseWriter, r *http.Request) {
	p, err := tenancy.RequireOwner(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	clientID, err := ids.Parse(chi.URLParam(r, "clientID"))
	if err != nil {
		httpx.Error(w, r, errs.Invalid(errs.CodeValidation, "clientID is not a valid identifier"))
		return
	}
	var req struct {
		FullName string `json:"full_name"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	var out Result
	if err := h.pool.InTenantTx(r.Context(), p.TenantID, func(tx pgx.Tx) error {
		var err error
		out, err = h.svc.Erase(r.Context(), tx, clientID, req.FullName)
		return err
	}); err != nil {
		httpx.Error(w, r, err)
		return
	}
	// Only once it is committed: nobody should be told it is done before it is.
	httpx.JSON(w, r, http.StatusOK, out)
}
