package shares

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
)

// testdata/arabic.json is read by the app's tests too
// (app/src/__tests__/pages.test.ts), so a client's page and the app show the
// same figures, dates and goal titles in Arabic.
type arabicVectors struct {
	Money []struct {
		Minor    int64  `json:"minor"`
		Currency string `json:"currency"`
		Want     string `json:"want"`
	} `json:"money"`
	Days   map[string]string `json:"days"`
	Months map[string]string `json:"months"`
	Loads  []struct {
		Grams int64  `json:"grams"`
		Units Units  `json:"units"`
		Want  string `json:"want"`
	} `json:"loads"`
	Volumes []struct {
		Grams int64  `json:"grams"`
		Units Units  `json:"units"`
		Want  string `json:"want"`
	} `json:"volumes"`
	Sets []struct {
		RecapSet
		Units Units  `json:"units"`
		Want  string `json:"want"`
	} `json:"sets"`
	Changes []struct {
		Measurement
		Units Units  `json:"units"`
		Name  string `json:"name"`
		Want  string `json:"want"`
	} `json:"changes"`
	Goals []struct {
		ReportGoal
		Kind string `json:"kind"`
		En   string `json:"en"`
		Ar   string `json:"ar"`
	} `json:"goals"`
}

func loadArabic(t *testing.T) arabicVectors {
	t.Helper()
	raw, err := os.ReadFile("testdata/arabic.json")
	if err != nil {
		t.Fatal(err)
	}
	var v arabicVectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Money) == 0 || len(v.Goals) == 0 {
		t.Fatal("no vectors")
	}
	return v
}

func TestArabicFiguresAreTheApps(t *testing.T) {
	v := loadArabic(t)
	p := printer{pagelang.Arabic}
	same := func(what, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s = %q, want %q", what, got, want)
		}
	}
	for _, m := range v.Money {
		same("money", p.Money(m.Minor, m.Currency), m.Want)
	}
	for day, want := range v.Days {
		d, _ := dates.Parse(day)
		same(day, p.Day(d), want)
	}
	for month, want := range v.Months {
		at, _ := time.Parse("2006-01", month)
		same(month, p.Month(at), want)
	}
	for _, l := range v.Loads {
		same("load", p.load(l.Grams, l.Units), l.Want)
	}
	for _, l := range v.Volumes {
		same("volume", p.volume(l.Grams, l.Units), l.Want)
	}
	for _, s := range v.Sets {
		same("set", p.set(s.RecapSet, s.Units), s.Want)
	}
	for _, c := range v.Changes {
		same("change", p.change(c.Measurement, c.Units), c.Want)
		same("measure", p.measureName(c.Measurement), c.Name)
	}
	for _, g := range v.Goals {
		// Whichever language it was saved in, each page says it in its own.
		for _, saved := range []string{g.En, g.Ar} {
			g.Title = saved
			same("title", p.title(g.ReportGoal), g.Ar)
			same("title", printer{pagelang.English}.title(g.ReportGoal), g.En)
		}
		g.Title = "My own words"
		same("typed title", p.title(g.ReportGoal), "My own words")
	}
}

var latinWord = regexp.MustCompile(`[A-Za-z]{3,}`)

func TestTheArabicPagesAreInArabic(t *testing.T) {
	s := loadScenario(t)
	report := pageIn(t, pagelang.Arabic, "report", s.Report)
	mustContain(t, report, `<html lang="ar" dir="rtl">`, "تقدم <bdi>", "<bdi>نوفمبر 2026</bdi>", "2 من 4", "8 مجموعات",
		"أقصى وزن تقديري 122.5 كغ بعد أن كان 120 كغ", "تحقق في 9 نوفمبر 2026", "لم يُقَس بعد", "<bdi>سكوات خلفي</bdi>")
	recap := pageIn(t, pagelang.Arabic, "recap", s.Recap)
	mustContain(t, recap, "عمل رائع، <bdi>Abdul Rahman</bdi>", "تمرين يوم 19 نوفمبر 2026", "52 دقيقة", "المجموعة 1</span>65 كغ × 6")
	gone := pageIn(t, pagelang.Arabic, "gone", nil)

	// What is left in English is what somebody typed: take that away and no
	// English word may remain.
	typed := []string{s.Report.BusinessName, s.Report.ClientFirstName, s.Report.Message, s.Recap.Message}
	for _, g := range s.Report.Goals {
		typed = append(typed, g.Title, g.CustomUnit)
	}
	for _, m := range s.Report.Measurements {
		typed = append(typed, printer{pagelang.Arabic}.measureName(m))
	}
	for _, e := range s.Recap.Exercises {
		typed = append(typed, e.Note)
		for _, set := range e.Sets {
			typed = append(typed, set.Note)
		}
	}
	for name, html := range map[string]string{"report": report, "recap": recap, "gone": gone} {
		_, body, _ := strings.Cut(html, "<body>")
		text := regexp.MustCompile(`<[^>]*>`).ReplaceAllString(body, " ")
		for _, w := range typed {
			if w != "" {
				text = strings.ReplaceAll(text, w, "")
			}
		}
		if left := latinWord.FindAllString(text, -1); len(left) > 0 {
			t.Errorf("the Arabic %s still says %q", name, left)
		}
	}
}
