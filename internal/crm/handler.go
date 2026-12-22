package crm

import (
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/patch"
	"github.com/NewMux/mtdrb_go/internal/tenancy"
)

// Handler exposes the CRM endpoints.
type Handler struct {
	svc  *Service
	pool *db.Pool
}

// NewHandler builds the CRM handler.
func NewHandler(svc *Service, pool *db.Pool) *Handler {
	return &Handler{svc: svc, pool: pool}
}

// Routes returns the trainer-facing CRM subtree.
//
// Every route here is mounted behind trainer authentication: a portal session
// reaches its own record through the portal subtree, not through these.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()

	r.Get("/", h.listClients)
	r.Post("/", h.createClient)

	r.Route("/tags", func(t chi.Router) {
		t.Get("/", h.listTags)
		t.Post("/", h.createTag)
		t.Delete("/{tagID}", h.deleteTag)
	})

	r.Route("/{clientID}", func(c chi.Router) {
		c.Get("/", h.getClient)
		c.Patch("/", h.updateClient)
		c.Delete("/", h.deleteClient)
		c.Put("/tags", h.setClientTags)

		c.Get("/parq", h.latestParQ)
		c.Post("/parq", h.submitParQ)
		c.Post("/parq/{responseID}/clearance", h.recordClearance)

		c.Get("/waivers", h.listSignatures)
		c.Post("/waivers/{waiverID}/sign", h.signWaiver)

		c.Get("/biometrics", h.listBiometrics)
		c.Post("/biometrics", h.recordBiometrics)
		c.Delete("/biometrics/{entryID}", h.deleteBiometrics)

		c.Get("/goals", h.listGoals)
		c.Put("/goals/{goalID}", h.saveGoal)
		c.Post("/goals/{goalID}/status", h.setGoalStatus)
		c.Delete("/goals/{goalID}", h.deleteGoal)

		c.Get("/notes", h.listNotes)
		c.Put("/notes/{noteID}", h.saveNote)
		c.Delete("/notes/{noteID}", h.deleteNote)

		c.Get("/injuries", h.listInjuries)
		c.Put("/injuries/{injuryID}", h.saveInjury)
		c.Post("/injuries/{injuryID}/status", h.setInjuryStatus)
		c.Delete("/injuries/{injuryID}", h.deleteInjury)
	})

	return r
}

// WaiverRoutes returns the waiver document endpoints, which are tenant-level
// rather than per-client.
func (h *Handler) WaiverRoutes() http.Handler {
	r := chi.NewRouter()
	r.Get("/", h.listWaivers)
	r.Post("/", h.createWaiver)
	return r
}

// withTenant runs fn in a transaction bound to the caller's tenant.
//
// The tenant comes from the verified token, never from the request, so a
// caller cannot name a tenant they do not belong to.
func (h *Handler) withTenant(w http.ResponseWriter, r *http.Request, fn func(tx pgx.Tx, tenantID ids.ID) error) {
	principal, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	if err := h.pool.InTenantTx(r.Context(), principal.TenantID, func(tx pgx.Tx) error {
		return fn(tx, principal.TenantID)
	}); err != nil {
		httpx.Error(w, r, err)
	}
}

func pathID(r *http.Request, name string) (ids.ID, error) {
	id, err := ids.Parse(chi.URLParam(r, name))
	if err != nil {
		return ids.Nil, errs.Invalid(errs.CodeValidation, "%s is not a valid identifier", name)
	}
	return id, nil
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

type clientRequest struct {
	FullName              string      `json:"full_name"`
	Email                 *string     `json:"email"`
	Phone                 *string     `json:"phone"`
	DateOfBirth           *dates.Date `json:"date_of_birth"`
	Status                Status      `json:"status"`
	EmergencyContactName  *string     `json:"emergency_contact_name"`
	EmergencyContactPhone *string     `json:"emergency_contact_phone"`
	MedicalNotes          *string     `json:"medical_notes"`
	AllowOverdraft        *bool       `json:"allow_overdraft"`
	DefaultRateMinor      *int64      `json:"default_rate_minor"`
	Language              *string     `json:"language"`
	Notes                 string      `json:"notes"`
	TagIDs                []ids.ID    `json:"tag_ids"`
}

func (h *Handler) createClient(w http.ResponseWriter, r *http.Request) {
	var req clientRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		// Mapped field by field rather than converted: the wire shape and the
		// service input are allowed to diverge, and a silent conversion would
		// break the moment either gains a field the other should not carry.
		//nolint:staticcheck // S1016: decoupling is deliberate.
		client, err := h.svc.Create(r.Context(), tx, tenantID, CreateInput{
			FullName:              req.FullName,
			Email:                 req.Email,
			Phone:                 req.Phone,
			DateOfBirth:           req.DateOfBirth.TimePtr(),
			Status:                req.Status,
			EmergencyContactName:  req.EmergencyContactName,
			EmergencyContactPhone: req.EmergencyContactPhone,
			MedicalNotes:          req.MedicalNotes,
			AllowOverdraft:        req.AllowOverdraft,
			DefaultRateMinor:      req.DefaultRateMinor,
			Language:              req.Language,
			Notes:                 req.Notes,
			TagIDs:                req.TagIDs,
		})
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, client)
		return nil
	})
}

// updateRequest is a client patch plus the one field only REST may carry:
// the encrypted medical notes. A field left out is left alone; a field sent
// as null is cleared (see patch.Field: a double pointer could not tell them
// apart, so null used to change nothing).
type updateRequest struct {
	ClientPatch
	MedicalNotes patch.Field[string] `json:"medical_notes"`
}

func (h *Handler) updateClient(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req updateRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	in := req.Input()
	in.MedicalNotes = req.MedicalNotes.Ptr()
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		client, err := h.svc.Update(r.Context(), tx, clientID, in)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, client)
		return nil
	})
}

func (h *Handler) getClient(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	// Medical notes are returned only when asked for explicitly, so a routine
	// profile fetch by a front-end cannot spread them around.
	withMedical := r.URL.Query().Get("include_medical") == "true"

	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		var client Client
		var err error
		if withMedical {
			client, err = h.svc.GetWithMedical(r.Context(), tx, clientID)
		} else {
			client, err = h.svc.Get(r.Context(), tx, clientID)
		}
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, client)
		return nil
	})
}

func (h *Handler) listClients(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := ListFilter{
		Status: Status(q.Get("status")),
		Search: q.Get("search"),
		Limit:  atoiOr(q.Get("limit"), 50),
		Offset: atoiOr(q.Get("offset"), 0),
	}
	if raw := q.Get("tag_id"); raw != "" {
		tagID, err := ids.Parse(raw)
		if err != nil {
			httpx.Error(w, r, errs.Invalid(errs.CodeValidation, "tag_id is not a valid identifier"))
			return
		}
		filter.TagID = &tagID
	}

	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		clients, err := h.svc.List(r.Context(), tx, filter)
		if err != nil {
			return err
		}
		if clients == nil {
			clients = []Client{}
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"clients": clients})
		return nil
	})
}

func (h *Handler) deleteClient(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		if err := h.svc.Delete(r.Context(), tx, clientID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

func (h *Handler) createTag(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name   string  `json:"name"`
		Colour *string `json:"colour"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		tag, err := h.svc.CreateTag(r.Context(), tx, tenantID, req.Name, req.Colour)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, tag)
		return nil
	})
}

func (h *Handler) listTags(w http.ResponseWriter, r *http.Request) {
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		tags, err := h.svc.ListTags(r.Context(), tx)
		if err != nil {
			return err
		}
		if tags == nil {
			tags = []Tag{}
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"tags": tags})
		return nil
	})
}

func (h *Handler) deleteTag(w http.ResponseWriter, r *http.Request) {
	tagID, err := pathID(r, "tagID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		if err := h.svc.DeleteTag(r.Context(), tx, tagID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

func (h *Handler) setClientTags(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		TagIDs []ids.ID `json:"tag_ids"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		if err := h.svc.SetTags(r.Context(), tx, tenantID, clientID, req.TagIDs); err != nil {
			return err
		}
		client, err := h.svc.Get(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, client)
		return nil
	})
}

// ---------------------------------------------------------------------------
// PAR-Q
// ---------------------------------------------------------------------------

func (h *Handler) submitParQ(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		Answers []ParQAnswer `json:"answers"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		response, err := h.svc.SubmitParQ(r.Context(), tx, tenantID, clientID, req.Answers)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, response)
		return nil
	})
}

// recordClearance records that a client whose PAR-Q asked for a doctor's
// clearance has it.
func (h *Handler) recordClearance(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	responseID, err := pathID(r, "responseID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		response, err := h.svc.RecordMedicalClearance(r.Context(), tx, clientID, responseID, nil)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, response)
		return nil
	})
}

func (h *Handler) latestParQ(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		response, err := h.svc.LatestParQ(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, response)
		return nil
	})
}

// ---------------------------------------------------------------------------
// Waivers
// ---------------------------------------------------------------------------

func (h *Handler) createWaiver(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title string `json:"title"`
		Body  string `json:"body"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		waiver, err := h.svc.CreateWaiver(r.Context(), tx, tenantID, req.Title, req.Body)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, waiver)
		return nil
	})
}

func (h *Handler) listWaivers(w http.ResponseWriter, r *http.Request) {
	activeOnly := r.URL.Query().Get("active") != "false"
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		waivers, err := h.svc.ListWaivers(r.Context(), tx, activeOnly)
		if err != nil {
			return err
		}
		if waivers == nil {
			waivers = []Waiver{}
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"waivers": waivers})
		return nil
	})
}

func (h *Handler) signWaiver(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	waiverID, err := pathID(r, "waiverID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		SignedName   string  `json:"signed_name"`
		MediaID      *ids.ID `json:"signature_media_id"`
		SignatureSVG *string `json:"signature_svg"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		sig, err := h.svc.Sign(r.Context(), tx, tenantID, SignInput{
			WaiverID:   waiverID,
			ClientID:   clientID,
			SignedName: req.SignedName,
			MediaID:    req.MediaID,
			SVG:        req.SignatureSVG,
			IP:         httpx.ClientAddress(r),
		})
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, sig)
		return nil
	})
}

func (h *Handler) listSignatures(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		sigs, err := h.svc.SignaturesFor(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		if sigs == nil {
			sigs = []Signature{}
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"signatures": sigs})
		return nil
	})
}

// ---------------------------------------------------------------------------
// Biometrics
// ---------------------------------------------------------------------------

func (h *Handler) recordBiometrics(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req struct {
		MeasuredOn     *dates.Date      `json:"measured_on"`
		WeightGrams    *int32           `json:"weight_grams"`
		BodyFatBP      *int32           `json:"body_fat_bp"`
		Circumferences map[string]int32 `json:"circumferences"`
		Notes          string           `json:"notes"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}

	in := BiometricInput{
		ClientID:       clientID,
		WeightGrams:    req.WeightGrams,
		BodyFatBP:      req.BodyFatBP,
		Circumferences: req.Circumferences,
		Notes:          req.Notes,
	}
	in.MeasuredOn = req.MeasuredOn.OrElse(time.Time{})

	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		entry, err := h.svc.RecordBiometrics(r.Context(), tx, tenantID, in)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusCreated, entry)
		return nil
	})
}

func (h *Handler) deleteBiometrics(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	entryID, err := pathID(r, "entryID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		if err := h.svc.DeleteBiometrics(r.Context(), tx, clientID, entryID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

func (h *Handler) listBiometrics(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	limit := atoiOr(r.URL.Query().Get("limit"), 100)

	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		entries, err := h.svc.BiometricHistory(r.Context(), tx, clientID, limit)
		if err != nil {
			return err
		}
		if entries == nil {
			entries = []BiometricEntry{}
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"entries": entries})
		return nil
	})
}

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

// goalRequest is a goal as a device sends it: the same document over REST
// and over sync (goal.save), so the two paths cannot drift apart.
type goalRequest struct {
	Kind           GoalKind    `json:"kind"`
	Metric         GoalMetric  `json:"metric"`
	Direction      string      `json:"direction"`
	Title          string      `json:"title"`
	ExerciseID     *ids.ID     `json:"exercise_id"`
	Site           *string     `json:"site"`
	DistanceMetres *int32      `json:"distance_metres"`
	CustomUnit     string      `json:"custom_unit"`
	BaselineValue  *int64      `json:"baseline_value"`
	TargetValue    *int64      `json:"target_value"`
	CurrentValue   *int64      `json:"current_value"`
	CurrentOn      *dates.Date `json:"current_on"`
	StartsOn       *dates.Date `json:"starts_on"`
	TargetDate     *dates.Date `json:"target_date"`
	Status         GoalStatus  `json:"status"`
	Notes          string      `json:"notes"`
	Deleted        bool        `json:"deleted"`
}

// GoalPayload is the goal.save operation's data: a goal request plus the
// ids that a REST call carries in its path.
type GoalPayload struct {
	ID       ids.ID `json:"id"`
	ClientID ids.ID `json:"client_id"`
	goalRequest
}

// Input converts a payload to what SaveGoal takes.
func (p GoalPayload) Input() GoalInput {
	id := p.ID
	return p.input(&id, p.ClientID)
}

func (r goalRequest) input(id *ids.ID, clientID ids.ID) GoalInput {
	return GoalInput{
		ID: id, ClientID: clientID, Kind: r.Kind, Metric: r.Metric, Direction: r.Direction,
		Title: r.Title, ExerciseID: r.ExerciseID, Site: r.Site, DistanceMetres: r.DistanceMetres,
		CustomUnit: r.CustomUnit, BaselineValue: r.BaselineValue, TargetValue: r.TargetValue,
		CurrentValue: r.CurrentValue, CurrentOn: r.CurrentOn.TimePtr(),
		StartsOn: r.StartsOn.OrElse(time.Time{}), TargetDate: r.TargetDate.TimePtr(),
		Status: r.Status, Notes: r.Notes, Deleted: r.Deleted,
	}
}

func (h *Handler) listGoals(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		goals, err := h.svc.GoalsFor(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"goals": goals})
		return nil
	})
}

// saveGoal is a PUT to the goal's own id: the device mints the id, so the
// same request sent twice is the same goal, not two.
func (h *Handler) saveGoal(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	goalID, err := pathID(r, "goalID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req goalRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		goal, err := h.svc.SaveGoal(r.Context(), tx, tenantID, req.input(&goalID, clientID))
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, goal)
		return nil
	})
}

// clientGoal reads a goal and checks it is the path's client's, so a goal id
// cannot be reached through another client's URL.
func (h *Handler) clientGoal(r *http.Request, tx pgx.Tx) (Goal, error) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		return Goal{}, err
	}
	goalID, err := pathID(r, "goalID")
	if err != nil {
		return Goal{}, err
	}
	goal, err := h.svc.GetGoal(r.Context(), tx, goalID)
	if err != nil {
		return Goal{}, err
	}
	if goal.ClientID != clientID {
		return Goal{}, errs.NotFound("goal")
	}
	return goal, nil
}

func (h *Handler) setGoalStatus(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Status     GoalStatus  `json:"status"`
		AchievedAt *time.Time  `json:"achieved_at"`
		AchievedOn *dates.Date `json:"achieved_on"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		goal, err := h.clientGoal(r, tx)
		if err != nil {
			return err
		}
		at := req.AchievedAt
		if at == nil {
			at = req.AchievedOn.TimePtr()
		}
		updated, err := h.svc.SetGoalStatus(r.Context(), tx, goal.ID, req.Status, at)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, updated)
		return nil
	})
}

func (h *Handler) deleteGoal(w http.ResponseWriter, r *http.Request) {
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		goal, err := h.clientGoal(r, tx)
		if err != nil {
			return err
		}
		if err := h.svc.DeleteGoal(r.Context(), tx, goal.ID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

// noteRequest is a note as a device sends it, over REST and over sync
// (note.save) alike.
type noteRequest struct {
	Kind      NoteKind   `json:"kind"`
	Body      string     `json:"body"`
	Pinned    bool       `json:"pinned"`
	SessionID *ids.ID    `json:"session_id"`
	WorkoutID *ids.ID    `json:"workout_id"`
	NotedAt   *time.Time `json:"noted_at"`
}

// NotePayload is the note.save operation's data: a note request plus the
// ids a REST call carries in its path.
type NotePayload struct {
	ID       ids.ID `json:"id"`
	ClientID ids.ID `json:"client_id"`
	noteRequest
}

// Input converts a payload to what SaveNote takes.
func (p NotePayload) Input(author *ids.ID) NoteInput {
	id := p.ID
	return p.input(&id, p.ClientID, author)
}

func (r noteRequest) input(id *ids.ID, clientID ids.ID, author *ids.ID) NoteInput {
	in := NoteInput{
		ID: id, ClientID: clientID, Kind: r.Kind, Body: r.Body, Pinned: r.Pinned,
		SessionID: r.SessionID, WorkoutID: r.WorkoutID, AuthorID: author,
	}
	if r.NotedAt != nil {
		in.NotedAt = *r.NotedAt
	}
	return in
}

func (h *Handler) listNotes(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	limit := atoiOr(r.URL.Query().Get("limit"), 100)
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		notes, err := h.svc.NotesFor(r.Context(), tx, clientID, limit)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"notes": notes})
		return nil
	})
}

// saveNote is a PUT to the note's own id, so the same request sent twice is
// one note.
func (h *Handler) saveNote(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	noteID, err := pathID(r, "noteID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req noteRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	principal, err := tenancy.RequireTrainer(r.Context())
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	author := principal.SubjectID
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		note, err := h.svc.SaveNote(r.Context(), tx, tenantID, req.input(&noteID, clientID, &author))
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, note)
		return nil
	})
}

func (h *Handler) deleteNote(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	noteID, err := pathID(r, "noteID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		note, err := h.svc.GetNote(r.Context(), tx, noteID)
		if err != nil {
			return err
		}
		if note.ClientID != clientID {
			return errs.NotFound("note")
		}
		if _, err := h.svc.DeleteNote(r.Context(), tx, noteID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

// ---------------------------------------------------------------------------
// Injuries
// ---------------------------------------------------------------------------

// injuryRequest is an injury as a device sends it, over REST and over sync
// (injury.save) alike.
type injuryRequest struct {
	BodyArea         string       `json:"body_area"`
	Side             string       `json:"side"`
	Title            string       `json:"title"`
	Description      string       `json:"description"`
	Severity         int16        `json:"severity"`
	Status           InjuryStatus `json:"status"`
	AvoidCategories  []string     `json:"avoid_categories"`
	AvoidExerciseIDs []ids.ID     `json:"avoid_exercise_ids"`
	OnsetOn          *dates.Date  `json:"onset_on"`
	ResolvedOn       *dates.Date  `json:"resolved_on"`
	Deleted          bool         `json:"deleted"`
}

// InjuryPayload is the injury.save operation's data.
type InjuryPayload struct {
	ID       ids.ID `json:"id"`
	ClientID ids.ID `json:"client_id"`
	injuryRequest
}

// Input converts a payload to what SaveInjury takes.
func (p InjuryPayload) Input() InjuryInput {
	id := p.ID
	return p.input(&id, p.ClientID)
}

func (r injuryRequest) input(id *ids.ID, clientID ids.ID) InjuryInput {
	return InjuryInput{
		ID: id, ClientID: clientID, BodyArea: r.BodyArea, Side: r.Side, Title: r.Title,
		Description: r.Description, Severity: r.Severity, Status: r.Status,
		AvoidCategories: r.AvoidCategories, AvoidExerciseIDs: r.AvoidExerciseIDs,
		OnsetOn: r.OnsetOn.TimePtr(), ResolvedOn: r.ResolvedOn.TimePtr(), Deleted: r.Deleted,
	}
}

func (h *Handler) listInjuries(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		injuries, err := h.svc.InjuriesFor(r.Context(), tx, clientID)
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, map[string]any{"injuries": injuries})
		return nil
	})
}

func (h *Handler) saveInjury(w http.ResponseWriter, r *http.Request) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	injuryID, err := pathID(r, "injuryID")
	if err != nil {
		httpx.Error(w, r, err)
		return
	}
	var req injuryRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, tenantID ids.ID) error {
		injury, err := h.svc.SaveInjury(r.Context(), tx, tenantID, req.input(&injuryID, clientID))
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, injury)
		return nil
	})
}

// clientInjury reads an injury and checks it is the path's client's.
func (h *Handler) clientInjury(r *http.Request, tx pgx.Tx) (Injury, error) {
	clientID, err := pathID(r, "clientID")
	if err != nil {
		return Injury{}, err
	}
	injuryID, err := pathID(r, "injuryID")
	if err != nil {
		return Injury{}, err
	}
	injury, err := h.svc.GetInjury(r.Context(), tx, injuryID)
	if err != nil {
		return Injury{}, err
	}
	if injury.ClientID != clientID {
		return Injury{}, errs.NotFound("injury")
	}
	return injury, nil
}

func (h *Handler) setInjuryStatus(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Status     InjuryStatus `json:"status"`
		ResolvedOn *dates.Date  `json:"resolved_on"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, r, err)
		return
	}
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		injury, err := h.clientInjury(r, tx)
		if err != nil {
			return err
		}
		updated, err := h.svc.SetInjuryStatus(r.Context(), tx, injury.ID, req.Status, req.ResolvedOn.TimePtr())
		if err != nil {
			return err
		}
		httpx.JSON(w, r, http.StatusOK, updated)
		return nil
	})
}

func (h *Handler) deleteInjury(w http.ResponseWriter, r *http.Request) {
	h.withTenant(w, r, func(tx pgx.Tx, _ ids.ID) error {
		injury, err := h.clientInjury(r, tx)
		if err != nil {
			return err
		}
		if err := h.svc.DeleteInjury(r.Context(), tx, injury.ID); err != nil {
			return err
		}
		httpx.NoContent(w, r)
		return nil
	})
}

func atoiOr(raw string, def int) int {
	if raw == "" {
		return def
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return def
	}
	return n
}
