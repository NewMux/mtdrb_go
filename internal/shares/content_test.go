package shares

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
)

type scenario struct {
	FirstNames map[string]string `json:"first_names"`
	Report     Report            `json:"report"`
	Recap      Recap             `json:"recap"`
}

func loadScenario(t *testing.T) scenario {
	t.Helper()
	raw, err := os.ReadFile("testdata/scenario.json")
	if err != nil {
		t.Fatal(err)
	}
	var s scenario
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func page(t *testing.T, name string, data any) string {
	t.Helper()
	return pageIn(t, pagelang.English, name, data)
}

func pageIn(t *testing.T, lang pagelang.Lang, name string, data any) string {
	t.Helper()
	var b bytes.Buffer
	if err := pages.Execute(&b, lang, name, data); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func mustContain(t *testing.T, html string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(html, want) {
			t.Errorf("the page does not say %q", want)
		}
	}
}

func TestFirstNames(t *testing.T) {
	for full, want := range loadScenario(t).FirstNames {
		if got := firstName(full); got != want {
			t.Errorf("firstName(%q) = %q, want %q", full, got, want)
		}
	}
}

func TestTheReportPageReadsAsAReport(t *testing.T) {
	html := page(t, "report", loadScenario(t).Report)
	mustContain(t, html,
		"November 2026", "Your month in training", "Great month. Keep the squats deep.",
		"2 of 4", "4,670 kg", "8 sets",
		"Estimated max 122.5 kg, up from 120 kg", "105 kg × 5",
		"Now 1 a week", "33%", "Achieved", "achieved 9 November 2026",
		"5 km", "Not measured yet", "target 27:30", "Now 6 reps",
		"Back Squat</bdi>, estimated max", "by 31 December 2026",
		"Body weight", "87.2 kg on 25 October 2026", "−1.1 kg", "−2 cm", "First reading", "101 cm",
		"noindex")
}

func TestAMonthStillRunningSaysSo(t *testing.T) {
	r := loadScenario(t).Report
	r.Complete = false
	to, _ := dates.Parse("2026-11-12")
	r.To = to
	mustContain(t, page(t, "report", r), "Your month so far, up to 12 November 2026")
}

func TestTheRecapPageReadsAsARecap(t *testing.T) {
	recap := loadScenario(t).Recap
	reps, zero := int32(1), int32(0)
	recap.Exercises = append(recap.Exercises, RecapExercise{Name: "Pull-Up", Sets: []RecapSet{{Reps: &reps, LoadGrams: &zero}, {}}})
	html := page(t, "recap", recap)
	mustContain(t, html, "Nice work, <bdi>Abdul Rahman</bdi>", "19 November 2026", "3,140 kg", "52 min",
		"Set 1</span>65 kg × 6", "110 kg × 3", "Brace earlier", "Slowed on the last rep", "1 rep\n", "done")

	recap.Units = Pounds
	mustContain(t, page(t, "recap", recap), "143.3 lb × 6", "6,923 lb")
}

// The words on these pages are typed by a trainer; none of them may become
// markup in a client's browser.
func TestTypedWordsAreEscaped(t *testing.T) {
	s := loadScenario(t)
	const evil = `<script>alert(1)</script>`
	s.Report.Message, s.Report.Goals[0].Title, s.Report.ClientFirstName = evil, evil, evil
	s.Recap.Message, s.Recap.Exercises[0].Note, s.Recap.BusinessName = evil, evil, evil
	for _, html := range []string{page(t, "report", s.Report), page(t, "recap", s.Recap)} {
		if strings.Contains(html, "<script>") {
			t.Error("typed text reached the page as markup")
		}
	}
}

// What a chat app shows under the link is seen by whoever is looking at the
// phone, so it says who it is from and not whose training it is.
func TestThePreviewNamesNobody(t *testing.T) {
	s := loadScenario(t)
	for _, html := range []string{page(t, "report", s.Report), page(t, "recap", s.Recap)} {
		head, _, _ := strings.Cut(html, "</head>")
		if strings.Contains(head, "Abdul") || !strings.Contains(head, "Rivera Strength") {
			t.Errorf("head = %s", head)
		}
	}
}
