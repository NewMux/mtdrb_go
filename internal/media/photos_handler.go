package media

import (
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

func photoIDs(r *http.Request) (clientID, photoID ids.ID, err error) {
	if clientID, err = pathID(r, "clientID"); err != nil {
		return
	}
	photoID, err = pathID(r, "photoID")
	return
}

func (h *Handler) savePhoto(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		ID      ids.ID      `json:"id"`
		MediaID ids.ID      `json:"media_id"`
		Pose    Pose        `json:"pose"`
		TakenOn *dates.Date `json:"taken_on"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	principal, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		photo, err := h.svc.SavePhoto(r.Context(), tx, tenantID, PhotoInput{
			ID: req.ID, ClientID: clientID, MediaID: req.MediaID, Pose: req.Pose,
			TakenOn: req.TakenOn.OrElse(time.Time{}), By: &principal.SubjectID,
		})
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, photo)
		return nil
	})
}

func (h *Handler) updatePhoto(w http.ResponseWriter, r *http.Request) {
	clientID, photoID, err := photoIDs(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		Pose    *Pose       `json:"pose"`
		TakenOn *dates.Date `json:"taken_on"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		photo, err := h.svc.UpdatePhoto(r.Context(), tx, clientID, photoID, req.Pose, req.TakenOn.TimePtr())
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, photo)
		return nil
	})
}

func (h *Handler) deletePhoto(w http.ResponseWriter, r *http.Request) {
	clientID, photoID, err := photoIDs(r)
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		if err := h.svc.DeletePhoto(r.Context(), tx, clientID, photoID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

func (h *Handler) setLogo(w http.ResponseWriter, r *http.Request) {
	if _, err := tenancy.RequireOwner(r.Context()); err != nil {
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
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		if err := h.svc.SetLogo(r.Context(), tx, tenantID, req.MediaID); err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"logo_media_id": req.MediaID})
		return nil
	})
}
