package scheduling

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/sharetoken"
)

// The practice's calendar as an RFC 5545 feed another calendar subscribes to.
//
// It leaves the building: whatever is in it is copied to whoever runs the
// trainer's calendar app. So it says when, what kind of session and where, a
// client's first name only when the trainer asked for names, and nothing
// about their health, their notes or how to reach them.

const (
	// feedPast and feedAhead are the days a subscriber is given.
	feedPast  = 30
	feedAhead = 180
)

// Feed is whether the calendar is being shared. The address is only ever in
// the answer to making one: its hash is all that is kept.
type Feed struct {
	Active             bool       `json:"active"`
	IncludeClientNames bool       `json:"include_client_names"`
	CreatedAt          *time.Time `json:"created_at"`
	URL                string     `json:"url,omitempty"`
}

// CalendarFeed says whether the practice's calendar is being shared.
func (s *Service) CalendarFeed(ctx context.Context, tx pgx.Tx) (Feed, error) {
	var f Feed
	err := tx.QueryRow(ctx,
		`SELECT include_client_names, created_at FROM calendar_feeds WHERE revoked_at IS NULL`).
		Scan(&f.IncludeClientNames, &f.CreatedAt)
	if db.IsNoRows(err) {
		return Feed{}, nil
	}
	if err != nil {
		return Feed{}, errs.Internal(err, "load calendar feed")
	}
	f.Active = true
	return f, nil
}

// NewCalendarFeed makes a new address and closes the one before it.
func (s *Service) NewCalendarFeed(ctx context.Context, tx pgx.Tx, tenantID ids.ID, by *ids.ID, names bool, baseURL string) (Feed, error) {
	// Two taps at once take turns, or the second would trip over the first.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE`, tenantID); err != nil {
		return Feed{}, errs.Internal(err, "lock calendar feed")
	}
	if err := s.CloseCalendarFeed(ctx, tx); err != nil {
		return Feed{}, err
	}
	token, err := sharetoken.New()
	if err != nil {
		return Feed{}, errs.Internal(err, "mint calendar feed token")
	}
	now := s.clock.Now()
	if _, err := tx.Exec(ctx, `
		INSERT INTO calendar_feeds (id, tenant_id, token_hash, include_client_names, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		ids.New(), tenantID, sharetoken.Hash(token), names, by, now); err != nil {
		return Feed{}, errs.Internal(err, "save calendar feed")
	}
	return Feed{
		Active: true, IncludeClientNames: names, CreatedAt: &now,
		URL: strings.TrimRight(baseURL, "/") + "/public/calendar/" + token + ".ics",
	}, nil
}

// CloseCalendarFeed turns the address off. Turning off what is off is fine.
func (s *Service) CloseCalendarFeed(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `UPDATE calendar_feeds SET revoked_at = $1 WHERE revoked_at IS NULL`, s.clock.Now())
	return errs.Wrap(err, "close calendar feed")
}

// feedEvent is one session as a subscriber sees it.
type feedEvent struct {
	id                       ids.ID
	starts, ends, changed    time.Time
	summary, location, names string
	cancelled                bool
}

// OpenCalendarFeed renders the calendar behind a token. A token that does not
// open says nothing about whether it ever did.
func (s *Service) OpenCalendarFeed(ctx context.Context, pool *db.Pool, token string) (string, error) {
	var tenantID ids.ID
	var names bool
	err := pool.Raw().QueryRow(ctx,
		`SELECT tenant_id, include_client_names FROM calendar_feed_lookup($1)`, sharetoken.Hash(token)).Scan(&tenantID, &names)
	if db.IsNoRows(err) {
		return "", errs.NotFound("calendar")
	}
	if err != nil {
		return "", errs.Internal(err, "resolve calendar token")
	}

	var practice string
	var events []feedEvent
	err = pool.InTenantTx(ctx, tenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT name FROM tenants WHERE id = $1`, tenantID).Scan(&practice); err != nil {
			return errs.Internal(err, "load whose calendar it is")
		}
		now := s.clock.Now()
		// A client's own home is where they live, and is usually named after
		// them, so it goes with the names.
		rows, err := tx.Query(ctx, `
			SELECT s.id, s.starts_at, s.ends_at, s.updated_at, t.name, s.status = 'cancelled',
			       CASE WHEN l.kind = 'client_home' AND NOT $3 THEN '' ELSE s.location END,
			       CASE WHEN $3 THEN coalesce((
			              SELECT string_agg(split_part(btrim(c.full_name), ' ', 1), ', ' ORDER BY c.full_name, c.id)
			                FROM session_attendees sa JOIN clients c ON c.id = sa.client_id
			               WHERE sa.session_id = s.id AND c.erased_at IS NULL
			                 -- Not whoever cancelled their place in one that goes ahead.
			                 AND (s.status = 'cancelled' OR sa.status NOT IN ('early_cancel', 'late_cancel'))), '') ELSE '' END
			  FROM sessions s
			  JOIN session_types t ON t.id = s.session_type_id
			  LEFT JOIN locations l ON l.id = s.location_id
			 WHERE s.starts_at >= $1 AND s.starts_at < $2
			 ORDER BY s.starts_at, s.id`,
			now.AddDate(0, 0, -feedPast), now.AddDate(0, 0, feedAhead), names)
		if err != nil {
			return errs.Internal(err, "load calendar")
		}
		events, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (feedEvent, error) {
			var e feedEvent
			err := row.Scan(&e.id, &e.starts, &e.ends, &e.changed, &e.summary, &e.cancelled, &e.location, &e.names)
			return e, err
		})
		if err != nil {
			return errs.Internal(err, "read calendar")
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return renderCalendar(practice, events), nil
}

// renderCalendar writes the feed. The same sessions give the same bytes, so
// that a calendar asking every hour can be told nothing has changed.
func renderCalendar(practice string, events []feedEvent) string {
	var b strings.Builder
	line := func(name, value string) { foldLine(&b, name+":"+value) }
	line("BEGIN", "VCALENDAR")
	line("VERSION", "2.0")
	line("PRODID", "-//CoachPulse//Calendar//EN")
	line("CALSCALE", "GREGORIAN")
	line("METHOD", "PUBLISH")
	line("X-WR-CALNAME", icsText(practice))
	line("REFRESH-INTERVAL;VALUE=DURATION", "PT1H")
	line("X-PUBLISHED-TTL", "PT1H")
	for _, e := range events {
		summary := e.summary
		if e.names != "" {
			summary += " - " + e.names
		}
		line("BEGIN", "VEVENT")
		line("UID", e.id.String()+"@coachpulse")
		line("DTSTAMP", icsTime(e.changed))
		line("LAST-MODIFIED", icsTime(e.changed))
		line("DTSTART", icsTime(e.starts))
		line("DTEND", icsTime(e.ends))
		line("SUMMARY", icsText(summary))
		if e.location != "" {
			line("LOCATION", icsText(e.location))
		}
		if e.cancelled {
			line("STATUS", "CANCELLED")
			line("TRANSP", "TRANSPARENT")
		} else {
			line("STATUS", "CONFIRMED")
		}
		line("END", "VEVENT")
	}
	line("END", "VCALENDAR")
	return b.String()
}

func icsTime(t time.Time) string { return t.UTC().Format("20060102T150405Z") }

var icsEscapes = strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\r\n", `\n`, "\n", `\n`, "\r", `\n`)

// icsText escapes a value. Without it a comma or a line break typed into a
// location would end the property, or start one of the typist's choosing.
func icsText(s string) string {
	return icsEscapes.Replace(s)
}

// foldLine ends a line with CRLF, breaking it before its 76th octet as the
// format asks and never inside a character: an Arabic letter is two octets.
func foldLine(b *strings.Builder, s string) {
	room := 75
	for len(s) > room {
		cut := room
		for !utf8.RuneStart(s[cut]) {
			cut--
		}
		b.WriteString(s[:cut])
		b.WriteString("\r\n ")
		s = s[cut:]
		room = 74 // the space that marks a continuation counts
	}
	b.WriteString(s)
	b.WriteString("\r\n")
}
