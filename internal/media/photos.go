package media

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Pose is which way the client faces. Two photos compare only in the same one.
type Pose string

const (
	PoseFront Pose = "front"
	PoseSide  Pose = "side"
	PoseBack  Pose = "back"
)

// Valid reports whether the pose is one the system recognises.
func (p Pose) Valid() bool { return p == PoseFront || p == PoseSide || p == PoseBack }

// Photo is a progress photo: whose, which way they face and when. The picture
// is MediaID, fetched through a download URL like any other object.
type Photo struct {
	ID        ids.ID     `json:"id"`
	ClientID  ids.ID     `json:"client_id"`
	MediaID   ids.ID     `json:"media_id"`
	Pose      Pose       `json:"pose"`
	TakenOn   dates.Date `json:"taken_on"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

// PhotoInput files an uploaded picture as a progress photo.
type PhotoInput struct {
	// ID is minted by the device, so that a retried request files one photo.
	ID       ids.ID
	ClientID ids.ID
	MediaID  ids.ID
	Pose     Pose
	TakenOn  time.Time
	By       *ids.ID
}

const photoColumns = `id, client_id, media_id, pose, taken_on, created_at, updated_at`

func scanPhoto(row pgx.Row) (Photo, error) {
	var p Photo
	var on time.Time
	err := row.Scan(&p.ID, &p.ClientID, &p.MediaID, &p.Pose, &on, &p.CreatedAt, &p.UpdatedAt)
	p.TakenOn = dates.Of(on)
	return p, err
}

func checkPose(p Pose) error {
	if !p.Valid() {
		return errs.Invalid(errs.CodeValidation, "a progress photo is from the front, the side or the back").
			WithField("pose", "must be front, side or back")
	}
	return nil
}

// checkTakenOn refuses a photo from the future. The day after today by the
// server's clock is allowed: it is already tomorrow east of here.
func (s *Service) checkTakenOn(on time.Time) error {
	if on.IsZero() {
		return errs.Invalid(errs.CodeValidation, "a progress photo needs the day it was taken").
			WithField("taken_on", "is required")
	}
	if on.After(s.clock.Now().Add(24 * time.Hour)) {
		return errs.Invalid(errs.CodeValidation, "a progress photo cannot be from the future").
			WithField("taken_on", "must not be in the future")
	}
	return nil
}

// SavePhoto files an uploaded picture. The upload is confirmed in the same
// step, so there is no moment at which a photo is listed and its file is not
// there, nor one at which the file is stored and nothing says what it is.
func (s *Service) SavePhoto(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in PhotoInput) (Photo, error) {
	if in.ID == ids.Nil {
		return Photo{}, errs.Invalid(errs.CodeValidation, "a photo needs the id the device minted").
			WithField("id", "is required")
	}
	if err := checkPose(in.Pose); err != nil {
		return Photo{}, err
	}
	if err := s.checkTakenOn(in.TakenOn); err != nil {
		return Photo{}, err
	}

	// A retry of a request whose answer was lost.
	existing, err := scanPhoto(tx.QueryRow(ctx,
		`SELECT `+photoColumns+` FROM progress_photos WHERE id = $1 AND client_id = $2 AND media_id = $3 AND deleted_at IS NULL`,
		in.ID, in.ClientID, in.MediaID))
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Photo{}, errs.Internal(err, "load progress photo")
	}

	obj, err := s.ConfirmUpload(ctx, tx, in.MediaID)
	if err != nil {
		return Photo{}, err
	}
	if obj.Kind != KindProgressPhoto || obj.ClientID == nil || *obj.ClientID != in.ClientID {
		return Photo{}, errs.Invalid(errs.CodeValidation, "that file is not a progress photo of this client").
			WithField("media_id", "must be a progress photo uploaded for this client")
	}

	photo, err := scanPhoto(tx.QueryRow(ctx, `
		INSERT INTO progress_photos (id, tenant_id, client_id, media_id, pose, taken_on, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT DO NOTHING
		RETURNING `+photoColumns,
		in.ID, tenantID, in.ClientID, in.MediaID, string(in.Pose), in.TakenOn, in.By))
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return Photo{}, errs.Conflict("photo_exists", "that photo has already been filed")
	case db.IsForeignKeyViolation(err):
		return Photo{}, errs.NotFound("client")
	case err != nil:
		return Photo{}, errs.Internal(err, "save progress photo")
	}
	return photo, nil
}

// UpdatePhoto corrects which way a photo faces or the day it was taken.
func (s *Service) UpdatePhoto(ctx context.Context, tx pgx.Tx, clientID, photoID ids.ID, pose *Pose, takenOn *time.Time) (Photo, error) {
	if pose != nil {
		if err := checkPose(*pose); err != nil {
			return Photo{}, err
		}
	}
	if takenOn != nil {
		if err := s.checkTakenOn(*takenOn); err != nil {
			return Photo{}, err
		}
	}
	photo, err := scanPhoto(tx.QueryRow(ctx, `
		UPDATE progress_photos SET pose = coalesce($3, pose), taken_on = coalesce($4, taken_on)
		 WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL
		RETURNING `+photoColumns, photoID, clientID, pose, takenOn))
	if errors.Is(err, pgx.ErrNoRows) {
		return Photo{}, errs.NotFound("progress photo")
	}
	return photo, errs.Wrap(err, "update progress photo")
}

// DeletePhoto removes a photo and its file.
func (s *Service) DeletePhoto(ctx context.Context, tx pgx.Tx, clientID, photoID ids.ID) error {
	var mediaID ids.ID
	err := tx.QueryRow(ctx,
		`SELECT media_id FROM progress_photos WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL`,
		photoID, clientID).Scan(&mediaID)
	if errors.Is(err, pgx.ErrNoRows) {
		return errs.NotFound("progress photo")
	}
	if err != nil {
		return errs.Internal(err, "load progress photo")
	}
	return s.Delete(ctx, tx, mediaID)
}

// SetLogo makes an uploaded picture the practice's logo, or with nil removes
// it. The one it replaces is deleted: nothing else uses it.
func (s *Service) SetLogo(ctx context.Context, tx pgx.Tx, tenantID ids.ID, mediaID *ids.ID) error {
	var previous *ids.ID
	if err := tx.QueryRow(ctx,
		`SELECT logo_media_id FROM tenants WHERE id = $1 FOR UPDATE`, tenantID).Scan(&previous); err != nil {
		return errs.Internal(err, "load logo")
	}
	if mediaID != nil {
		obj, err := s.ConfirmUpload(ctx, tx, *mediaID)
		if err != nil {
			return err
		}
		if obj.Kind != KindLogo {
			return errs.Invalid(errs.CodeValidation, "that file was not uploaded as a logo").
				WithField("media_id", "must be a logo")
		}
		if previous != nil && *previous == *mediaID {
			return nil
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE tenants SET logo_media_id = $2 WHERE id = $1`, tenantID, mediaID); err != nil {
		return errs.Internal(err, "set logo")
	}
	if previous != nil {
		if err := s.Delete(ctx, tx, *previous); err != nil && errs.KindOf(err) != errs.KindNotFound {
			return err
		}
	}
	return nil
}

// LogoURL is a short-lived address for the bound practice's logo, or "" when
// it has none.
func (s *Service) LogoURL(ctx context.Context, tx pgx.Tx) (string, error) {
	var mediaID *ids.ID
	if err := tx.QueryRow(ctx,
		`SELECT logo_media_id FROM tenants WHERE id = current_tenant_id()`).Scan(&mediaID); err != nil {
		return "", errs.Internal(err, "load logo")
	}
	if mediaID == nil {
		return "", nil
	}
	d, err := s.DownloadURL(ctx, tx, *mediaID)
	return d.URL, err
}

// EraseClient deletes every file held about a client, and the records of
// them. The files go first: if one cannot be removed the records stay, so the
// next attempt still knows where it is.
func (s *Service) EraseClient(ctx context.Context, tx pgx.Tx, clientID ids.ID) (int, error) {
	// A form-check video hangs off a set and may have been uploaded without
	// naming the client.
	const theirs = `client_id = $1 OR id IN (
		SELECT sl.form_check_media_id FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
		 WHERE w.client_id = $1)`
	rows, err := tx.Query(ctx,
		`SELECT storage_key FROM media_objects WHERE deleted_at IS NULL AND (`+theirs+`)`, clientID)
	if err != nil {
		return 0, errs.Internal(err, "list the client's files")
	}
	keys, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return 0, errs.Internal(err, "read the client's files")
	}
	for _, key := range keys {
		if err := s.presigner.Delete(ctx, key); err != nil {
			return 0, errs.Internal(err, "remove stored object")
		}
	}
	if _, err := tx.Exec(ctx,
		`UPDATE waiver_signatures SET signature_media_id = NULL WHERE client_id = $1`, clientID); err != nil {
		return 0, errs.Internal(err, "release signature files")
	}
	if _, err := tx.Exec(ctx, `DELETE FROM media_objects WHERE `+theirs, clientID); err != nil {
		return 0, errs.Internal(err, "delete file records")
	}
	return len(keys), nil
}
