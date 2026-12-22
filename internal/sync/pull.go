// Package sync moves data between the server and the offline clients.
//
// The two directions are deliberately asymmetric.
//
// Pull is rows: the client mirrors server state into local SQLite, so a
// trainer standing in a basement can read their roster and today's programme.
//
// Push is *operations*, not rows — see push.go. A generic row upsert would
// bypass every business rule in the system: a synced attendance row that did
// not burn a credit or post revenue would leave the calendar and the books
// disagreeing, which is exactly the failure this product exists to prevent.
package sync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/clock"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
)

// collection is one syncable table and the columns a client is allowed to see.
//
// The projection is explicit rather than `SELECT *` for the same reason the
// public invoice payload is assembled by hand: a column added later must not
// start flowing to every device by default. Encrypted medical notes, share
// token hashes and signed waiver bodies are all absent on purpose.
type collection struct {
	Name    string
	Table   string
	Columns string
}

// collections is the full set a client mirrors.
//
// Rows are never hard-deleted from these tables; a removal sets deleted_at,
// which bumps server_seq, so the client sees the row again and drops it
// locally. That is why no separate tombstone table exists.
//
// Erasing a client is the exception: their rows are really deleted, and
// clients.erased_at is what tells a device to drop everything it holds about
// them (internal/erasure).
var collections = []collection{
	// The practice's own row: what the device needs to draw the week, bound
	// a booking and know whether it may send. Targets and the rest of the
	// automations stay on the server; nothing offline reads them.
	{"settings", "tenants", `id, name AS business_name, default_currency AS currency, timezone,
		country, language, document_language, digits, week_start, working_hours,
		session_timeout_days, buffer_minutes, allow_overdraft, no_show_is_billable,
		low_balance_threshold,
		coalesce((automations->>'inactive_after_days')::int, 0) AS inactive_after_days, plan, plan_status, trial_ends_at, plan_renews_on,
		cancel_at_period_end, vat_registered, trn, vat_rate_bp, prices_include_vat,
		onboarded_at, invoice_due_days, invoice_note, cancellation_policy, logo_media_id, updated_at`},

	// How clients pay. Not new to a device — every issued invoice's snapshot
	// carries a copy — but the live rows are what the settings screen edits.
	{"payment_methods", "payment_methods", `id, kind::text AS kind, label, details,
		instructions, is_default, sort_order, archived_at, updated_at`},

	// Removed tags stay as tombstones (deleted_at) so devices hear of them.
	{"tags", "tags", `id, name, colour, created_at, updated_at, deleted_at`},

	// A client's tags ride on the client row: changing them touches it.
	{"clients", "clients", `id, full_name, email, phone, date_of_birth, status::text AS status,
		emergency_contact_name, emergency_contact_phone, allow_overdraft,
		default_rate_minor, notes, language, created_at, updated_at, deleted_at, erased_at,
		(SELECT coalesce(jsonb_agg(ct.tag_id ORDER BY ct.tag_id), '[]'::jsonb)
		   FROM client_tags ct WHERE ct.client_id = clients.id) AS tag_ids`},

	{"biometric_entries", "biometric_entries", `id, client_id, measured_on, weight_grams,
		body_fat_bp, circumferences, notes, created_at, updated_at, deleted_at`},

	// Which progress photos exist. The pictures are fetched one at a time
	// through short-lived addresses, and never sync.
	{"progress_photos", "progress_photos", `id, client_id, media_id, pose, taken_on,
		created_at, updated_at, deleted_at`},

	{"client_goals", "client_goals", `id, client_id, kind, metric, direction, title,
		exercise_id, site, distance_metres, custom_unit, baseline_value, target_value,
		current_value, current_on, starts_on, target_date, status, achieved_at, notes,
		created_at, updated_at, deleted_at`},

	// The coach's timeline of notes on each client. Trainer-private by
	// policy, so a portal session pulls none.
	{"client_notes", "client_notes", `id, client_id, kind, body, pinned, session_id,
		workout_id, author_id, noted_at, created_at, updated_at, deleted_at`},

	// The injury log, structured so a device can warn offline when an
	// exercise loads an injured area (ADR 0007). Diagnoses stay in the
	// encrypted medical notes, which no projection carries.
	{"client_injuries", "client_injuries", `id, client_id, body_area, side, title, description,
		severity, status, avoid_categories, avoid_exercise_ids, onset_on, resolved_on,
		created_at, updated_at, deleted_at`},

	// The answers without their follow-up detail: that is medical free text,
	// which stays off devices like the encrypted medical notes (ADR 0003).
	{"parq_responses", "parq_responses", `id, client_id,
		(SELECT coalesce(jsonb_agg(a - 'detail' ORDER BY n), '[]'::jsonb)
		   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(answers) = 'array' THEN answers ELSE '[]'::jsonb END)
		        WITH ORDINALITY AS x(a, n)) AS answers,
		requires_clearance, cleared_at, completed_at, updated_at`},

	// The practice's waiver documents, every version: a device shows the
	// active one to sign, and a signature names the version it was given.
	{"waivers", "waivers", `id, title, body, version, is_active, created_at, updated_at`},

	// signed_body, signed_ip and the drawn strokes are omitted: the body is
	// large, and the address and the strokes are evidentiary detail no device
	// needs to hold. Whether a signature was drawn is enough to show.
	{"waiver_signatures", "waiver_signatures", `id, waiver_id, client_id, signed_name,
		signed_at, signature_media_id, signature_svg IS NOT NULL AS drawn`},

	{"packages", "packages", `id, client_id, invoice_id, name, credits_total,
		credits_remaining, unit_price_minor, currency, purchased_on, expires_at,
		status::text AS status`},

	{"credit_transactions", "credit_transactions", `id, package_id, client_id, delta,
		reason::text AS reason, session_attendee_id, journal_entry_id, memo, created_at`},

	{"session_types", "session_types", `id, name, duration_minutes, capacity, credit_cost,
		colour, archived_at`},

	{"locations", "locations", `id, name, kind::text AS kind, address, region, colour,
		is_primary, archived_at, updated_at`},

	{"package_offers", "package_offers", `id, name, description, kind::text AS kind, credits,
		price_minor, currency, price_includes_vat, validity_days, cycle::text AS cycle,
		session_type_id, sort_order, archived_at, updated_at`},

	{"sessions", "sessions", `id, session_type_id, series_id, starts_at, ends_at,
		status::text AS status, location, location_id, notes, created_at, updated_at`},

	{"session_attendees", "session_attendees", `id, session_id, client_id,
		status::text AS status, credits_charged, marked_at, notes, created_at, updated_at`},

	// share_token_hash is absent: it is the secret behind a public link and
	// has no business on a device.
	{"invoices", "invoices", `id, client_id, number, status::text AS status, currency,
		total_minor, net_minor, vat_minor, vat_rate_bp, vat_number, issue_date, due_date, notes, payment_instructions_snapshot, recurring_invoice_id,
		issued_at, settled_at, voided_at, created_at, updated_at, deleted_at`},

	{"recurring_invoices", "recurring_invoices", `id, client_id, currency, lines, notes, cadence, every,
		starts_on, ends_on, next_run_on, last_run_on, auto_issue, due_days, payment_method_id,
		paused_at, problem, created_at, updated_at, deleted_at`},

	{"payments", "payments", `id, invoice_id, client_id, amount_minor, currency,
		instrument::text AS instrument, received_on, reference, notes,
		journal_entry_id, reversed_by, reverses_id, created_at`},

	{"expenses", "expenses", `id, spent_on, amount_minor, currency, category,
		instrument::text AS instrument, vendor, notes, receipt_media_id,
		voided_at, void_reason, created_at, updated_at`},

	// The categories an expense is filed under are the expense accounts
	// themselves. The rest of the chart stays on the server: a trainer is
	// never shown account codes (ADR 0001).
	{"expense_categories", `(SELECT * FROM accounts WHERE type = 'expense' AND slug IS NOT NULL) a`,
		`id, slug, name, is_system, archived_at`},

	{"exercises", "exercises", `id, name, category::text AS category, primary_muscle,
		equipment, instructions, video_url, demo_media_id, is_custom, archived_at`},

	// The structure travels on the programme row as one document — blocks,
	// days, prescriptions — because the builder edits and saves it whole, and
	// SaveProgram touches the programme row on every save so its server_seq
	// moves whenever anything inside it does. Built field by field, like every
	// other projection here.
	{"programs", "programs", `id, name, description, is_template, archived_at,
		created_at, updated_at,
		(SELECT jsonb_build_object('blocks', coalesce(jsonb_agg(jsonb_build_object(
			'id', b.id, 'name', b.name, 'weeks', b.weeks, 'sort_order', b.sort_order, 'notes', b.notes,
			'days', (SELECT coalesce(jsonb_agg(jsonb_build_object(
				'id', d.id, 'name', d.name, 'sort_order', d.sort_order, 'notes', d.notes,
				'prescriptions', (SELECT coalesce(jsonb_agg(jsonb_build_object(
					'id', pe.id, 'exercise_id', pe.exercise_id, 'sort_order', pe.sort_order,
					'target_sets', pe.target_sets, 'target_reps_min', pe.target_reps_min,
					'target_reps_max', pe.target_reps_max, 'target_load_grams', pe.target_load_grams,
					'target_rpe_tenths', pe.target_rpe_tenths, 'target_rir', pe.target_rir,
					'rest_seconds', pe.rest_seconds, 'tempo', pe.tempo,
					'superset_group', pe.superset_group, 'notes', pe.notes
				) ORDER BY pe.sort_order), '[]'::jsonb) FROM program_exercises pe WHERE pe.day_id = d.id)
			) ORDER BY d.sort_order), '[]'::jsonb) FROM program_days d WHERE d.block_id = b.id)
		) ORDER BY b.sort_order), '[]'::jsonb))
		   FROM program_blocks b WHERE b.program_id = programs.id) AS structure`},

	{"program_assignments", "program_assignments", `id, program_id, client_id, starts_on,
		ends_on, status::text AS status, notes, created_at, updated_at`},

	{"workout_sessions", "workout_sessions", `id, client_id, assignment_id, day_id,
		session_id, week_number, performed_on, status::text AS status, notes,
		created_at, updated_at, deleted_at`},

	{"set_logs", "set_logs", `id, workout_session_id, exercise_id, program_exercise_id,
		set_index, reps, load_grams, rpe_tenths, rir, rest_seconds, tempo,
		is_warmup, completed, notes, form_check_media_id, created_at, updated_at, deleted_at`},

	// Swaps and exercise notes. Never removed: a swap undone is the same row
	// with nothing swapped, and a note cleared is an empty one.
	{"workout_exercises", "workout_exercises", `id, workout_session_id, slot_id, exercise_id,
		swapped_from_exercise_id, notes, created_at, updated_at`},
}

// program_blocks, program_days and program_exercises carry no server_seq of
// their own: the programme structure rides on its programme row as one
// document (see the programs projection above), because a block edited in
// isolation is not a thing a trainer does.
//
// Session types used to be sent whole on a first sync only, which meant a type
// created afterwards never reached the device. They are sequenced like
// everything else now. A device still holding the old "delivered" marker of 1
// in its cursor receives every type on its next pull, since every real
// sequence number is higher — so it heals without a client change.

// Cursor tracks progress per collection.
//
// A single global sequence number cannot work here, and the paging test is
// what proved it: collections are read in order, so a page that fills its
// budget on `clients` would advance one shared cursor past every `exercises`
// row behind it, and those rows would never be delivered again. The data loss
// is silent, which is the worst kind.
//
// So progress is per collection. The client treats the encoded form as opaque
// and hands it back unchanged.
type Cursor map[string]int64

// Encode renders a cursor as an opaque token.
func (c Cursor) Encode() string {
	if len(c) == 0 {
		return ""
	}
	raw, err := json.Marshal(c)
	if err != nil {
		// Marshalling a map[string]int64 cannot fail.
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

// DecodeCursor parses a token from a client.
//
// An unreadable cursor is an error rather than a silent reset: quietly
// restarting from zero would have a device re-download everything and look
// like a performance problem instead of the bug it is.
func DecodeCursor(token string) (Cursor, error) {
	if strings.TrimSpace(token) == "" {
		return Cursor{}, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return nil, errs.Invalid(errs.CodeValidation, "the sync cursor is not readable").
			WithField("cursor", "must be a token returned by a previous pull")
	}
	var c Cursor
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, errs.Invalid(errs.CodeValidation, "the sync cursor is not readable").
			WithField("cursor", "must be a token returned by a previous pull")
	}
	for collection, seq := range c {
		if seq < 0 {
			return nil, errs.Invalid(errs.CodeValidation,
				"the sync cursor for %s is negative", collection)
		}
	}
	return c, nil
}

// Reset restarts the named collections from the beginning. Unknown names and
// blanks are ignored: a device naming a collection this server has never heard
// of should still sync the rest.
func (c Cursor) Reset(collectionNames []string) {
	for _, name := range collectionNames {
		name = strings.TrimSpace(name)
		if name != "" {
			delete(c, name)
		}
	}
}

// Changes is one collection's slice of a pull.
type Changes struct {
	Collection string            `json:"collection"`
	Rows       []json.RawMessage `json:"rows"`
}

// PullResult is everything that changed since a cursor.
type PullResult struct {
	// Cursor is opaque; the client stores it and sends it back untouched.
	Cursor  string    `json:"cursor"`
	Changes []Changes `json:"changes"`
	// HasMore tells the client to pull again immediately rather than waiting
	// for the next sync interval.
	HasMore    bool   `json:"has_more"`
	ServerTime string `json:"server_time"`
}

// Service reads and applies sync traffic.
type Service struct {
	clock clock.Clock
}

// NewService builds the sync service.
func NewService(c clock.Clock) *Service {
	if c == nil {
		c = clock.System{}
	}
	return &Service{clock: c}
}

// maxPullRows bounds one page across all collections, so a first sync on a
// large account arrives in chunks rather than as one enormous response a
// phone has to hold in memory.
const maxPullRows = 500

// Pull returns everything visible to the caller that changed since the cursor.
//
// Visibility is not decided here: the query runs inside the caller's
// tenant-bound transaction, so row-level security narrows a trainer to their
// tenant and a portal client to their own rows. Sync gets the same isolation
// as every other read, for free, because it does not try to be clever.
func (s *Service) Pull(ctx context.Context, tx pgx.Tx, cursor Cursor, limit int) (PullResult, error) {
	if limit <= 0 || limit > maxPullRows {
		limit = maxPullRows
	}
	if cursor == nil {
		cursor = Cursor{}
	}

	next := make(Cursor, len(collections))
	for k, v := range cursor {
		next[k] = v
	}

	// Nothing at or above the oldest open writer's reservation is read, so
	// the cursor never passes a row that has not committed yet.
	ceiling, err := watermark(ctx, tx)
	if err != nil {
		return PullResult{}, err
	}

	result := PullResult{
		Changes:    []Changes{},
		ServerTime: s.clock.Now().Format(time.RFC3339),
	}
	remaining := limit

	for _, c := range collections {
		if remaining <= 0 {
			// Budget spent. Collections not reached keep their existing
			// cursor, so nothing is skipped — they are simply read next time.
			result.HasMore = true
			break
		}
		since := cursor[c.Name]

		query := `SELECT to_jsonb(r), r.server_seq
		            FROM (SELECT ` + c.Columns + `, server_seq FROM ` + c.Table + `
		                   WHERE server_seq > $1 AND server_seq <= $3
		                   ORDER BY server_seq LIMIT $2) r`

		rows, err := tx.Query(ctx, query, since, remaining, ceiling)
		if err != nil {
			return PullResult{}, errs.Internal(err, "pull %s", c.Name)
		}

		changes := Changes{Collection: c.Name}
		highest := since
		for rows.Next() {
			var raw []byte
			var seq int64
			if err := rows.Scan(&raw, &seq); err != nil {
				rows.Close()
				return PullResult{}, errs.Internal(err, "scan %s", c.Name)
			}
			if seq > highest {
				highest = seq
			}
			changes.Rows = append(changes.Rows, json.RawMessage(raw))
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return PullResult{}, errs.Internal(err, "read %s", c.Name)
		}

		// The cursor advances only as far as this collection's own rows, so a
		// truncated page resumes exactly where it stopped.
		next[c.Name] = highest

		if len(changes.Rows) > 0 {
			if len(changes.Rows) == remaining {
				result.HasMore = true
			}
			remaining -= len(changes.Rows)
			result.Changes = append(result.Changes, changes)
		}
	}

	result.Cursor = next.Encode()
	return result, nil
}

// Checkpoint is the current high-water mark, for a client that wants to start
// syncing from "now" rather than replaying history. Like a pull, it stops
// below any transaction still writing, so starting from it skips nothing that
// commits afterwards.
func (s *Service) Checkpoint(ctx context.Context, tx pgx.Tx) (Cursor, error) {
	seq, err := watermark(ctx, tx)
	if err != nil {
		return nil, err
	}
	c := make(Cursor, len(collections))
	for _, col := range collections {
		c[col.Name] = seq
	}
	return c, nil
}

// syncWriterTag marks the advisory locks bump_sync_seq takes, in the top 16
// bits of the key (20261001090000_sync_integrity.sql). The rest of the key is
// the sequence number the writing transaction reserved before numbering any
// row.
const syncWriterTag = 0x5359

// watermark is the highest server_seq that is safe to read: every row at or
// below it belongs to a transaction that has finished.
//
// server_seq is drawn when a row is written, not when its transaction
// commits, so sequence order and commit order differ. A transaction that
// writes a synced row first reserves a sequence number and holds a shared
// advisory lock keyed by it until it ends; every row it numbers is above the
// reservation. The watermark is just below the lowest reservation still held,
// or, with no writer open, the sequence's high-water mark.
//
// The two reads are ordered, and the order is what makes it sound: the high-
// water mark first, then the locks. A writer that drew a number at or below
// that mark had already taken its lock, so it is either seen holding it or
// has finished — and a finished transaction's rows are visible to the
// statements that follow, each of which takes a fresh snapshot (READ
// COMMITTED). A writer that starts after the mark was read numbers its rows
// above it.
func watermark(ctx context.Context, tx pgx.Tx) (int64, error) {
	var high int64
	if err := tx.QueryRow(ctx, `SELECT last_value FROM sync_seq`).Scan(&high); err != nil {
		return 0, errs.Internal(err, "read the sync high-water mark")
	}
	var oldest *int64
	if err := tx.QueryRow(ctx, `
		SELECT min(((classid::bigint << 32) | objid::bigint) & x'0000FFFFFFFFFFFF'::bigint)
		  FROM pg_locks
		 WHERE locktype = 'advisory' AND objsubid = 1
		   AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
		   AND (classid::bigint >> 16) = $1
		   AND pid <> pg_backend_pid()`, syncWriterTag).Scan(&oldest); err != nil {
		return 0, errs.Internal(err, "read open sync writers")
	}
	if oldest != nil && *oldest-1 < high {
		return *oldest - 1, nil
	}
	return high, nil
}
