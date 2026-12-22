package crm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Measurements are stored as integers in their smallest sensible unit —
// grams, basis points, millimetres — for the same reason money is. Kilograms
// versus pounds is a display choice; the stored value should never round.

// BiometricEntry is one set of body measurements.
type BiometricEntry struct {
	ID          ids.ID    `json:"id"`
	ClientID    ids.ID    `json:"client_id"`
	MeasuredOn  time.Time `json:"measured_on"`
	WeightGrams *int32    `json:"weight_grams,omitempty"`
	// BodyFatBP is basis points: 1550 means 15.50%.
	BodyFatBP *int32 `json:"body_fat_bp,omitempty"`
	// Circumferences are millimetres keyed by site, open-ended because
	// trainers measure different sites for different goals.
	Circumferences map[string]int32 `json:"circumferences,omitempty"`
	Notes          string           `json:"notes"`
	CreatedAt      time.Time        `json:"created_at"`
	ServerSeq      int64            `json:"server_seq"`
}

// BiometricInput describes a measurement to record.
type BiometricInput struct {
	// ID is the id the device minted offline, when there is one.
	ID             *ids.ID
	ClientID       ids.ID
	MeasuredOn     time.Time
	WeightGrams    *int32
	BodyFatBP      *int32
	Circumferences map[string]int32
	Notes          string
}

// RecordBiometrics stores a measurement.
func (s *Service) RecordBiometrics(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in BiometricInput) (BiometricEntry, error) {
	if in.WeightGrams != nil && *in.WeightGrams <= 0 {
		return BiometricEntry{}, errs.Invalid(errs.CodeValidation, "weight must be positive").
			WithField("weight_grams", "must be greater than zero")
	}
	if in.BodyFatBP != nil && (*in.BodyFatBP < 0 || *in.BodyFatBP > 10000) {
		return BiometricEntry{}, errs.Invalid(errs.CodeValidation, "body fat must be between 0 and 100 percent").
			WithField("body_fat_bp", "must be between 0 and 10000 basis points")
	}
	circumferences, err := normaliseSites(in.Circumferences)
	if err != nil {
		return BiometricEntry{}, err
	}
	if in.WeightGrams == nil && in.BodyFatBP == nil && len(circumferences) == 0 && strings.TrimSpace(in.Notes) == "" {
		return BiometricEntry{}, errs.Invalid(errs.CodeValidation, "a measurement needs something measured").
			WithField("circumferences", "enter a weight, a body fat or at least one circumference")
	}
	if in.MeasuredOn.IsZero() {
		in.MeasuredOn = s.clock.Now()
	}
	measuredOn := time.Date(in.MeasuredOn.Year(), in.MeasuredOn.Month(), in.MeasuredOn.Day(), 0, 0, 0, 0, time.UTC)

	payload, err := json.Marshal(circumferences)
	if err != nil {
		return BiometricEntry{}, errs.Internal(err, "encode circumferences")
	}

	e := BiometricEntry{
		ID: db.ResolveID(in.ID), ClientID: in.ClientID, MeasuredOn: measuredOn,
		WeightGrams: in.WeightGrams, BodyFatBP: in.BodyFatBP,
		Circumferences: circumferences, Notes: in.Notes,
	}
	// DO NOTHING so a retried push converges rather than failing on the key.
	scanErr := tx.QueryRow(ctx, `
		INSERT INTO biometric_entries
			(id, tenant_id, client_id, measured_on, weight_grams, body_fat_bp, circumferences, notes)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (id) DO NOTHING
		RETURNING created_at, server_seq`,
		e.ID, tenantID, in.ClientID, measuredOn, in.WeightGrams, in.BodyFatBP, payload, in.Notes,
	).Scan(&e.CreatedAt, &e.ServerSeq)

	switch {
	case errors.Is(scanErr, pgx.ErrNoRows):
		existing, readErr := s.getBiometricEntry(ctx, tx, e.ID)
		if readErr != nil {
			return BiometricEntry{}, db.ErrIDTakenElsewhere("measurement")
		}
		return existing, nil
	case db.IsForeignKeyViolation(scanErr):
		return BiometricEntry{}, errs.NotFound("client")
	case scanErr != nil:
		return BiometricEntry{}, errs.Internal(scanErr, "record biometrics")
	}
	return e, nil
}

const (
	// A trainer's own list of sites, not a data dump: the entry is mirrored
	// to every device.
	maxSites      = 30
	maxSiteLength = 40
	// Three metres round is past any body; it is a slip of the decimal point.
	maxCircumferenceMM = 3000
)

// siteKey is how a place measured is stored: lower case, single spaces.
func siteKey(name string) string { return strings.ToLower(strings.Join(strings.Fields(name), " ")) }

// normaliseSites tidies the names of the places measured, so that "Left  Calf"
// and "left calf" build one history and not two. The five everyday sites are
// stored in lower case already; a trainer's own keeps its words and loses
// only its capitals, which the app puts back.
func normaliseSites(in map[string]int32) (map[string]int32, error) {
	refuse := func(format string, args ...any) error {
		return errs.Invalid(errs.CodeValidation, format, args...).
			WithField("circumferences", fmt.Sprintf(format, args...))
	}
	if len(in) > maxSites {
		return nil, refuse("a measurement holds at most %d sites", maxSites)
	}
	out := make(map[string]int32, len(in))
	for raw, mm := range in {
		site := siteKey(raw)
		if site == "" || utf8.RuneCountInString(site) > maxSiteLength {
			return nil, refuse("a site needs a name of at most %d characters", maxSiteLength)
		}
		if mm <= 0 || mm > maxCircumferenceMM {
			return nil, refuse("%q must be between 1 and %d millimetres", site, maxCircumferenceMM)
		}
		if _, twice := out[site]; twice {
			return nil, refuse("%q is there twice", site)
		}
		out[site] = mm
	}
	return out, nil
}

// getBiometricEntry reads one measurement, under row-level security.
//
// Used to tell a replayed insert from an id that belongs to another tenant:
// this returns nothing in the second case, which is the whole point.
func (s *Service) getBiometricEntry(ctx context.Context, tx pgx.Tx, id ids.ID) (BiometricEntry, error) {
	var e BiometricEntry
	var payload []byte
	if err := tx.QueryRow(ctx, `
		SELECT id, client_id, measured_on, weight_grams, body_fat_bp, circumferences,
		       notes, created_at, server_seq
		  FROM biometric_entries
		 WHERE id = $1 AND deleted_at IS NULL`, id,
	).Scan(&e.ID, &e.ClientID, &e.MeasuredOn, &e.WeightGrams, &e.BodyFatBP,
		&payload, &e.Notes, &e.CreatedAt, &e.ServerSeq); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return BiometricEntry{}, errs.NotFound("measurement")
		}
		return BiometricEntry{}, errs.Internal(err, "read measurement")
	}
	if err := json.Unmarshal(payload, &e.Circumferences); err != nil {
		return BiometricEntry{}, errs.Internal(err, "decode circumferences")
	}
	return e, nil
}

// BiometricHistory returns a client's measurements, most recent first.
func (s *Service) BiometricHistory(ctx context.Context, tx pgx.Tx, clientID ids.ID, limit int) ([]BiometricEntry, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := tx.Query(ctx, `
		SELECT id, client_id, measured_on, weight_grams, body_fat_bp, circumferences, notes,
		       created_at, server_seq
		  FROM biometric_entries
		 WHERE client_id = $1 AND deleted_at IS NULL
		 ORDER BY measured_on DESC, created_at DESC
		 LIMIT $2`, clientID, limit)
	if err != nil {
		return nil, errs.Internal(err, "load biometric history")
	}
	defer rows.Close()

	var out []BiometricEntry
	for rows.Next() {
		var e BiometricEntry
		var payload []byte
		if err := rows.Scan(&e.ID, &e.ClientID, &e.MeasuredOn, &e.WeightGrams, &e.BodyFatBP,
			&payload, &e.Notes, &e.CreatedAt, &e.ServerSeq); err != nil {
			return nil, errs.Internal(err, "scan biometric entry")
		}
		if err := json.Unmarshal(payload, &e.Circumferences); err != nil {
			return nil, errs.Internal(err, "decode circumferences")
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read biometric history")
	}
	return out, nil
}

// DeleteBiometrics removes a measurement entered by mistake. A correction is
// this and a new entry: a reading is what the scale or the tape said on a day.
//
// Removing one that is already removed changes nothing, so two devices that
// both corrected the same slip agree.
func (s *Service) DeleteBiometrics(ctx context.Context, tx pgx.Tx, clientID, entryID ids.ID) error {
	tag, err := tx.Exec(ctx,
		`UPDATE biometric_entries SET deleted_at = coalesce(deleted_at, now())
		  WHERE id = $1 AND client_id = $2`, entryID, clientID)
	if err != nil {
		return errs.Internal(err, "delete measurement")
	}
	if tag.RowsAffected() == 0 {
		return errs.NotFound("measurement")
	}
	return nil
}
