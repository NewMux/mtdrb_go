package scheduling

import (
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

func TestRenderCalendar(t *testing.T) {
	at := time.Date(2026, 3, 2, 9, 30, 0, 0, time.FixedZone("GST", 4*3600))
	id := ids.New()
	got := renderCalendar("Iron, Works", []feedEvent{{
		id: id, starts: at, ends: at.Add(time.Hour), changed: at.AddDate(0, 0, -1),
		summary: "1-on-1", names: "Dana, Leo", location: "Gym; floor 2\nATTENDEE:mailto:x@example.com", cancelled: true,
	}})
	for _, want := range []string{
		"BEGIN:VCALENDAR\r\nVERSION:2.0\r\n", `X-WR-CALNAME:Iron\, Works` + "\r\n",
		"UID:" + id.String() + "@coachpulse\r\n", "DTSTART:20260302T053000Z\r\n", "DTEND:20260302T063000Z\r\n",
		`SUMMARY:1-on-1 - Dana\, Leo` + "\r\n", `LOCATION:Gym\; floor 2\nATTENDEE:mailto:x@example.com` + "\r\n",
		"STATUS:CANCELLED\r\n", "END:VEVENT\r\nEND:VCALENDAR\r\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	// A line break somebody typed must not start a property of its own.
	if strings.Contains(got, "\r\nATTENDEE") || strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") {
		t.Errorf("a typed line break got through:\n%q", got)
	}
}

func TestLongLinesFoldBetweenCharacters(t *testing.T) {
	for _, text := range []string{strings.Repeat("a", 300), strings.Repeat("مدرب ", 60), "x" + strings.Repeat("م", 100), strings.Repeat("b", 75)} {
		var b strings.Builder
		foldLine(&b, text)
		lines := strings.Split(strings.TrimSuffix(b.String(), "\r\n"), "\r\n")
		for _, l := range lines {
			if len(l) > 75 || !utf8.ValidString(l) {
				t.Errorf("%d octets, valid %v: %q", len(l), utf8.ValidString(l), l)
			}
		}
		if back := strings.ReplaceAll(strings.TrimSuffix(b.String(), "\r\n"), "\r\n ", ""); back != text {
			t.Errorf("unfolds to %q", back)
		}
	}
}
