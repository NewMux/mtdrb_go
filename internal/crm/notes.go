package crm

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// Coach notes are a timeline per client: what was said at a check-in, how a
// session went, the thing to remember next week. They used to be one text
// field the app overwrote, so every new note erased the last
// (20261019090000_notes_and_injuries.sql).
//
// Notes are trainer-private. Row-level security admits no portal session, so
// nothing here needs to remember to filter them out.

// NoteKind is what a note records.
type NoteKind string

const (
	// NoteGeneral is a plain note.
	NoteGeneral NoteKind = "note"
	// NoteCheckIn is a check-in: how the client says they are doing.
	NoteCheckIn NoteKind = "check_in"
	// NoteSession is about one session or workout.
	NoteSession NoteKind = "session"
)

// Valid reports whether the kind is one the system recognises.
func (k NoteKind) Valid() bool {
	return k == NoteGeneral || k == NoteCheckIn || k == NoteSession
}

// maxNoteLength bounds a note. A note longer than this is a document, and a
// paste of one by mistake should be refused rather than synced to every
// device the trainer owns.
const maxNoteLength = 10000

// Note is one entry in a client's timeline.
type Note struct {
	ID        ids.ID     `json:"id"`
	ClientID  ids.ID     `json:"client_id"`
	Kind      NoteKind   `json:"kind"`
	Body      string     `json:"body"`
	Pinned    bool       `json:"pinned"`
	SessionID *ids.ID    `json:"session_id"`
	WorkoutID *ids.ID    `json:"workout_id"`
	AuthorID  *ids.ID    `json:"author_id"`
	NotedAt   time.Time  `json:"noted_at"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
	DeletedAt *time.Time `json:"deleted_at,omitempty"`
	ServerSeq int64      `json:"server_seq"`
}

// NoteInput is a note as the trainer last saved it: the whole note, last
// write wins (ADR 0004).
type NoteInput struct {
	// ID is the id the device minted offline, when there is one.
	ID        *ids.ID
	ClientID  ids.ID
	Kind      NoteKind
	Body      string
	Pinned    bool
	SessionID *ids.ID
	WorkoutID *ids.ID
	// NotedAt is when the trainer wrote it. Zero means now, and a moment
	// ahead of the server's clock (a fast phone) is now too, so a note cannot
	// sit above everything written after it. An edit that leaves it zero keeps
	// the moment the note already has.
	NotedAt time.Time
	// QueuedAt is when the device queued the save. It dates a new note that
	// came without NotedAt, and never moves one already dated.
	QueuedAt time.Time
	// AuthorID is the trainer saving it; it is kept from the first save.
	AuthorID *ids.ID
}

const noteColumns = `id, client_id, kind, body, pinned, session_id, workout_id, author_id,
	noted_at, created_at, updated_at, deleted_at, server_seq`

func scanNote(row pgx.Row) (Note, error) {
	var n Note
	err := row.Scan(&n.ID, &n.ClientID, &n.Kind, &n.Body, &n.Pinned, &n.SessionID, &n.WorkoutID,
		&n.AuthorID, &n.NotedAt, &n.CreatedAt, &n.UpdatedAt, &n.DeletedAt, &n.ServerSeq)
	return n, err
}

// SaveNote writes a new note or replaces one the trainer edited.
//
// A note that was deleted stays deleted: an edit queued on a device that had
// not heard of the removal answers with the removed note instead of bringing
// it back, as a removed goal does.
func (s *Service) SaveNote(ctx context.Context, tx pgx.Tx, tenantID ids.ID, in NoteInput) (Note, error) {
	if in.Kind == "" {
		in.Kind = NoteGeneral
	}
	if !in.Kind.Valid() {
		return Note{}, errs.Invalid(errs.CodeValidation, "unknown note kind %q", in.Kind).
			WithField("kind", "must be note, check_in or session")
	}
	in.Body = strings.TrimSpace(in.Body)
	if in.Body == "" || len([]rune(in.Body)) > maxNoteLength {
		return Note{}, errs.Invalid(errs.CodeValidation, "a note needs some text, up to %d characters", maxNoteLength).
			WithField("body", "is required, up to 10000 characters")
	}

	sessionKnown, workoutKnown := false, false
	if in.ID != nil {
		existing, err := s.getNote(ctx, tx, *in.ID, true)
		switch {
		case err == nil:
			if existing.ClientID != in.ClientID {
				return Note{}, errs.Invalid(errs.CodeValidation, "a note belongs to one client and cannot be moved").
					WithField("client_id", "must be the note's own client")
			}
			if existing.DeletedAt != nil {
				return existing, nil
			}
			if in.NotedAt.IsZero() {
				in.NotedAt = existing.NotedAt
			}
			// A link already on the note was checked when it was made. The
			// client may have been taken off the session since, and that must
			// not make the note impossible to edit.
			sessionKnown = sameID(in.SessionID, existing.SessionID)
			workoutKnown = sameID(in.WorkoutID, existing.WorkoutID)
		case errs.KindOf(err) != errs.KindNotFound:
			return Note{}, err
		}
	}
	if in.NotedAt.IsZero() {
		in.NotedAt = in.QueuedAt
	}
	if now := s.clock.Now(); in.NotedAt.IsZero() || in.NotedAt.After(now) {
		in.NotedAt = now
	}

	if err := requireVisible(ctx, tx,
		`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, in.ClientID, "client"); err != nil {
		return Note{}, err
	}
	// The session and workout a note is about must be this client's own: a
	// note cannot hang off another client's workout, or another practice's.
	if in.SessionID != nil && !sessionKnown {
		if err := requireRow(ctx, tx, "session", `
			SELECT 1 FROM session_attendees WHERE session_id = $1 AND client_id = $2`,
			*in.SessionID, in.ClientID); err != nil {
			return Note{}, errs.Invalid(errs.CodeValidation, "the session is not one this client attended").
				WithField("session_id", "must be one of this client's sessions")
		}
	}
	if in.WorkoutID != nil && !workoutKnown {
		if err := requireRow(ctx, tx, "workout", `
			SELECT 1 FROM workout_sessions WHERE id = $1 AND client_id = $2`,
			*in.WorkoutID, in.ClientID); err != nil {
			return Note{}, errs.Invalid(errs.CodeValidation, "the workout is not this client's").
				WithField("workout_id", "must be one of this client's workouts")
		}
	}

	id := db.ResolveID(in.ID)
	row := tx.QueryRow(ctx, `
		INSERT INTO client_notes
			(id, tenant_id, client_id, kind, body, pinned, session_id, workout_id, author_id, noted_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (id) DO UPDATE SET
			kind = excluded.kind, body = excluded.body, pinned = excluded.pinned,
			session_id = excluded.session_id, workout_id = excluded.workout_id,
			noted_at = excluded.noted_at
		  WHERE client_notes.deleted_at IS NULL
		RETURNING `+noteColumns,
		id, tenantID, in.ClientID, string(in.Kind), in.Body, in.Pinned, in.SessionID, in.WorkoutID,
		in.AuthorID, in.NotedAt)
	n, err := scanNote(row)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		// The id exists, yet it was not visible above: another practice's.
		return Note{}, db.ErrIDTakenElsewhere("note")
	case db.IsRLSViolation(err):
		return Note{}, db.ErrIDTakenElsewhere("note")
	case db.IsForeignKeyViolation(err):
		return Note{}, errs.NotFound("client")
	case err != nil:
		return Note{}, errs.Internal(err, "save note")
	}
	return n, nil
}

// DeleteNote removes a note. Deleting one already gone is not an error, so a
// replay or a second device converges.
func (s *Service) DeleteNote(ctx context.Context, tx pgx.Tx, noteID ids.ID) (Note, error) {
	existing, err := s.getNote(ctx, tx, noteID, true)
	if err != nil {
		return Note{}, err
	}
	if existing.DeletedAt != nil {
		return existing, nil
	}
	n, err := scanNote(tx.QueryRow(ctx, `
		UPDATE client_notes SET deleted_at = $2 WHERE id = $1
		RETURNING `+noteColumns, noteID, s.clock.Now()))
	if err != nil {
		return Note{}, errs.Internal(err, "delete note")
	}
	return n, nil
}

// NotesFor lists a client's notes: pinned first, then newest first.
func (s *Service) NotesFor(ctx context.Context, tx pgx.Tx, clientID ids.ID, limit int) ([]Note, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := tx.Query(ctx, `
		SELECT `+noteColumns+` FROM client_notes
		 WHERE client_id = $1 AND deleted_at IS NULL
		 ORDER BY pinned DESC, noted_at DESC, id DESC
		 LIMIT $2`, clientID, limit)
	if err != nil {
		return nil, errs.Internal(err, "list notes")
	}
	defer rows.Close()
	out := []Note{}
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, errs.Internal(err, "scan note")
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read notes")
	}
	return out, nil
}

// GetNote reads one note under row-level security.
func (s *Service) GetNote(ctx context.Context, tx pgx.Tx, noteID ids.ID) (Note, error) {
	return s.getNote(ctx, tx, noteID, false)
}

func (s *Service) getNote(ctx context.Context, tx pgx.Tx, noteID ids.ID, includeDeleted bool) (Note, error) {
	n, err := scanNote(tx.QueryRow(ctx, `
		SELECT `+noteColumns+` FROM client_notes
		 WHERE id = $1 AND ($2 OR deleted_at IS NULL)`, noteID, includeDeleted))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Note{}, errs.NotFound("note")
		}
		return Note{}, errs.Internal(err, "read note")
	}
	return n, nil
}

// sameID reports whether both name the same record.
func sameID(a, b *ids.ID) bool { return a != nil && b != nil && *a == *b }

// requireRow is requireVisible for a check that needs more than one
// argument: the row must exist and be visible under row-level security.
func requireRow(ctx context.Context, tx pgx.Tx, what, query string, args ...any) error {
	var one int
	if err := tx.QueryRow(ctx, query, args...).Scan(&one); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errs.NotFound("%s", what)
		}
		return errs.Internal(err, "read %s", what)
	}
	return nil
}
