package crm

import (
	"context"
	"net/netip"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Waiver is a liability release or training contract.
type Waiver struct {
	ID        ids.ID    `json:"id"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	Version   int       `json:"version"`
	IsActive  bool      `json:"is_active"`
	CreatedAt time.Time `json:"created_at"`
}

// Signature is a client's acceptance of a specific waiver text.
type Signature struct {
	ID         ids.ID    `json:"id"`
	WaiverID   ids.ID    `json:"waiver_id"`
	ClientID   ids.ID    `json:"client_id"`
	SignedName string    `json:"signed_name"`
	SignedAt   time.Time `json:"signed_at"`
	// MediaID points at the drawn signature image in private storage.
	MediaID *ids.ID `json:"signature_media_id,omitempty"`
	// Drawn says the client drew a signature as well as typing their name.
	// The strokes themselves are evidence and stay on the server.
	Drawn bool `json:"drawn"`
}

// CreateWaiver adds a waiver document.
func (s *Service) CreateWaiver(ctx context.Context, tx pgx.Tx, tenantID ids.ID, title, body string) (Waiver, error) {
	return s.PublishWaiver(ctx, tx, tenantID, nil, title, body)
}

// maxWaiverBody bounds a waiver's text. A real liability release is a page or
// two; this is room for ten.
const maxWaiverBody = 20000

// PublishWaiver adds a waiver document, or the next version of one, under the
// id a device minted. A device publishes the practice's first waiver the
// moment a client is about to sign it, so this is as offline as signing; a
// replay answers with the version already published.
func (s *Service) PublishWaiver(ctx context.Context, tx pgx.Tx, tenantID ids.ID, id *ids.ID, title, body string) (Waiver, error) {
	if id != nil && *id != ids.Nil {
		if existing, err := s.waiverByID(ctx, tx, *id); err == nil {
			return existing, nil
		} else if errs.KindOf(err) != errs.KindNotFound {
			return Waiver{}, err
		}
	}
	title, body = strings.TrimSpace(title), strings.TrimSpace(body)
	if title == "" {
		return Waiver{}, errs.Invalid(errs.CodeValidation, "a waiver needs a title").
			WithField("title", "is required")
	}
	if body == "" {
		return Waiver{}, errs.Invalid(errs.CodeValidation, "a waiver needs a body").
			WithField("body", "is required")
	}

	if len(title) > 200 {
		return Waiver{}, errs.Invalid(errs.CodeValidation, "waiver title is too long").
			WithField("title", "must be at most 200 characters")
	}
	if len(body) > maxWaiverBody {
		return Waiver{}, errs.Invalid(errs.CodeValidation, "waiver text is too long").
			WithField("body", "must be at most 20000 characters")
	}

	w := Waiver{ID: db.ResolveID(id), Title: title, Body: body, Version: 1, IsActive: true}
	// The version is derived from what already exists under this title, so a
	// revision is a new row rather than an edit. A signature is only meaningful
	// against the exact wording agreed to, so previous versions must survive.
	err := tx.QueryRow(ctx, `
		INSERT INTO waivers (id, tenant_id, title, body, version, is_active)
		VALUES ($1, $2, $3, $4,
		        (SELECT coalesce(max(version), 0) + 1 FROM waivers
		          WHERE tenant_id = $2 AND lower(title) = lower($3)),
		        true)
		RETURNING version, created_at`,
		w.ID, tenantID, w.Title, w.Body).Scan(&w.Version, &w.CreatedAt)
	if err != nil {
		if db.IsUniqueViolation(err, "waivers_pkey") {
			// Not visible above, so it is another practice's id.
			return Waiver{}, db.ErrIDTakenElsewhere("waiver")
		}
		return Waiver{}, errs.Internal(err, "create waiver")
	}

	// Only the newest version of a title stays active for new signatures.
	if _, err := tx.Exec(ctx,
		`UPDATE waivers SET is_active = false
		  WHERE tenant_id = $1 AND lower(title) = lower($2) AND id <> $3`,
		tenantID, w.Title, w.ID); err != nil {
		return Waiver{}, errs.Internal(err, "retire previous waiver versions")
	}
	return w, nil
}

func (s *Service) waiverByID(ctx context.Context, tx pgx.Tx, id ids.ID) (Waiver, error) {
	var w Waiver
	err := tx.QueryRow(ctx, `
		SELECT id, title, body, version, is_active, created_at FROM waivers WHERE id = $1`, id,
	).Scan(&w.ID, &w.Title, &w.Body, &w.Version, &w.IsActive, &w.CreatedAt)
	if err != nil {
		if db.IsNoRows(err) {
			return Waiver{}, errs.NotFound("waiver")
		}
		return Waiver{}, errs.Internal(err, "load waiver")
	}
	return w, nil
}

// ListWaivers returns the tenant's waivers, newest version of each first.
func (s *Service) ListWaivers(ctx context.Context, tx pgx.Tx, activeOnly bool) ([]Waiver, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, title, body, version, is_active, created_at
		  FROM waivers
		 WHERE (NOT $1 OR is_active)
		 ORDER BY title, version DESC`, activeOnly)
	if err != nil {
		return nil, errs.Internal(err, "list waivers")
	}
	defer rows.Close()

	var out []Waiver
	for rows.Next() {
		var w Waiver
		if err := rows.Scan(&w.ID, &w.Title, &w.Body, &w.Version, &w.IsActive, &w.CreatedAt); err != nil {
			return nil, errs.Internal(err, "scan waiver")
		}
		out = append(out, w)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read waivers")
	}
	return out, nil
}

// SignInput captures a signing event.
type SignInput struct {
	WaiverID   ids.ID
	ClientID   ids.ID
	SignedName string
	// ID is the id the device minted, so a replay is the same signature.
	ID *ids.ID
	// MediaID is the uploaded signature image, if one was drawn.
	MediaID *ids.ID
	// SVG is a signature drawn on the device as SVG path data, which works
	// without signal where an image upload cannot.
	SVG *string
	// SignedAt is when the client signed; nil, or ahead of the server's
	// clock, is now.
	SignedAt *time.Time
	// IP is recorded for evidentiary weight. An unparseable value is dropped
	// rather than rejected: a missing address must not block a client from
	// signing a waiver on a gym floor.
	IP string
}

// maxSignatureSVG bounds drawn strokes, as the column's check does.
const maxSignatureSVG = 32768

// Sign records a client's acceptance of a waiver.
func (s *Service) Sign(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in SignInput) (Signature, error) {
	name := strings.TrimSpace(in.SignedName)
	if name == "" {
		return Signature{}, errs.Invalid(errs.CodeValidation, "a signature needs a name").
			WithField("signed_name", "is required")
	}
	if len(name) > 200 {
		return Signature{}, errs.Invalid(errs.CodeValidation, "the signed name is too long").
			WithField("signed_name", "must be at most 200 characters")
	}
	svg := trimPtr(in.SVG)
	if svg != nil && (len(*svg) > maxSignatureSVG || !validSVGPath(*svg)) {
		return Signature{}, errs.Invalid(errs.CodeValidation, "the drawn signature is not one this server can keep").
			WithField("signature_svg", "must be SVG path data (M, L, Q, C and numbers), at most 32 KB")
	}
	// Under row-level security: referential checks do not see policies, so
	// the foreign key alone would accept another practice's client.
	if err := requireVisible(ctx, tx,
		`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, in.ClientID, "client"); err != nil {
		return Signature{}, err
	}

	var ip *string
	if addr, err := netip.ParseAddr(strings.TrimSpace(in.IP)); err == nil {
		v := addr.String()
		ip = &v
	}

	// One signature per client and waiver. Checked before the insert rather
	// than caught from it, so a second signature from another device is
	// answered cleanly instead of aborting the caller's transaction.
	if existing, err := s.SignatureOf(ctx, tx, in.ClientID, in.WaiverID); err == nil {
		if in.ID != nil && existing.ID == *in.ID {
			return existing, nil
		}
		return Signature{}, errs.Conflict("already_signed",
			"this client has already signed that waiver")
	} else if errs.KindOf(err) != errs.KindNotFound {
		return Signature{}, err
	}

	signedAt := s.clock.Now()
	if in.SignedAt != nil && !in.SignedAt.IsZero() && in.SignedAt.Before(signedAt) {
		signedAt = *in.SignedAt
	}
	sig := Signature{
		ID: db.ResolveID(in.ID), WaiverID: in.WaiverID, ClientID: in.ClientID,
		SignedName: name, MediaID: in.MediaID, Drawn: svg != nil,
	}

	// signed_body snapshots the text as shown. Copying it rather than relying
	// on the waiver row is what makes the record hold up later: the waiver row
	// could be retired or its title reused, but the evidence of what this
	// person actually agreed to must not move.
	err := tx.QueryRow(ctx, `
		INSERT INTO waiver_signatures
			(id, tenant_id, waiver_id, client_id, signature_media_id, signed_body, signed_name,
			 signed_ip, signature_svg, signed_at)
		SELECT $1, $2, w.id, $4, $5, w.body, $6, $7::inet, $8, $9
		  FROM waivers w WHERE w.id = $3
		ON CONFLICT (id) DO NOTHING
		RETURNING signed_at`,
		sig.ID, tenantID, in.WaiverID, in.ClientID, in.MediaID, name, ip, svg, signedAt,
	).Scan(&sig.SignedAt)
	if err != nil {
		if db.IsNoRows(err) {
			// Either the waiver is not this practice's, or the id was used
			// before: a replay of this signature answers with it.
			if existing, getErr := s.signatureByID(ctx, tx, sig.ID); getErr == nil {
				if existing.ClientID != in.ClientID || existing.WaiverID != in.WaiverID {
					return Signature{}, db.ErrIDTakenElsewhere("signature")
				}
				return existing, nil
			}
			if visible := requireVisible(ctx, tx, `SELECT 1 FROM waivers WHERE id = $1`, in.WaiverID, "waiver"); visible == nil {
				return Signature{}, db.ErrIDTakenElsewhere("signature")
			}
			return Signature{}, errs.NotFound("waiver")
		}
		if db.IsUniqueViolation(err, "waiver_signatures_unique") {
			return Signature{}, errs.Conflict("already_signed",
				"this client has already signed that waiver")
		}
		if db.IsForeignKeyViolation(err) {
			return Signature{}, errs.NotFound("client or waiver")
		}
		return Signature{}, errs.Internal(err, "record signature")
	}
	return sig, nil
}

// SignatureOf is the client's signature on a waiver, if they signed it.
func (s *Service) SignatureOf(ctx context.Context, tx pgx.Tx, clientID, waiverID ids.ID) (Signature, error) {
	return scanSignature(tx.QueryRow(ctx, `
		SELECT `+signatureColumns+` FROM waiver_signatures WHERE client_id = $1 AND waiver_id = $2`,
		clientID, waiverID))
}

func (s *Service) signatureByID(ctx context.Context, tx pgx.Tx, id ids.ID) (Signature, error) {
	return scanSignature(tx.QueryRow(ctx,
		`SELECT `+signatureColumns+` FROM waiver_signatures WHERE id = $1`, id))
}

const signatureColumns = `id, waiver_id, client_id, signed_name, signed_at, signature_media_id,
	signature_svg IS NOT NULL`

func scanSignature(row pgx.Row) (Signature, error) {
	var sig Signature
	if err := row.Scan(&sig.ID, &sig.WaiverID, &sig.ClientID, &sig.SignedName,
		&sig.SignedAt, &sig.MediaID, &sig.Drawn); err != nil {
		if db.IsNoRows(err) {
			return Signature{}, errs.NotFound("signature")
		}
		return Signature{}, errs.Internal(err, "load signature")
	}
	return sig, nil
}

// validSVGPath accepts only path commands and numbers, so a stored signature
// can never carry markup to whatever draws it.
func validSVGPath(path string) bool {
	for _, r := range path {
		switch {
		case r >= '0' && r <= '9':
		case strings.ContainsRune("MLQCZmlqcz .,-", r):
		default:
			return false
		}
	}
	return true
}

// SignaturesFor returns a client's signed waivers.
func (s *Service) SignaturesFor(ctx context.Context, tx pgx.Tx, clientID ids.ID) ([]Signature, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+signatureColumns+`
		  FROM waiver_signatures WHERE client_id = $1 ORDER BY signed_at DESC`, clientID)
	if err != nil {
		return nil, errs.Internal(err, "list signatures")
	}
	defer rows.Close()

	var out []Signature
	for rows.Next() {
		var sig Signature
		if err := rows.Scan(&sig.ID, &sig.WaiverID, &sig.ClientID, &sig.SignedName,
			&sig.SignedAt, &sig.MediaID, &sig.Drawn); err != nil {
			return nil, errs.Internal(err, "scan signature")
		}
		out = append(out, sig)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read signatures")
	}
	return out, nil
}
