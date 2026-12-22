package shares

import (
	"bytes"
	"fmt"
	"html/template"
	"math"
	"net/http"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/logger"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
)

// These are the pages a client opens from a WhatsApp message: on a phone, with
// no account, often with one bar of signal. So each is one document with its
// styles inside and nothing else to fetch, which also means there is no other
// server to tell that the page was opened.
//
// Like the invoice, the layout lives in HTML so that a PDF, when that ships,
// is rendered from the same source (ADR 0006).

// printer puts figures into a page's language.
type printer struct{ pagelang.Lang }

// load prints grams in the page's units, as the app does.
func (p printer) load(grams int64, u Units) string {
	if u == Pounds {
		return trimZeros(strconv.FormatFloat(float64(grams)/453.59237, 'f', 1, 64)) + " " + p.Unit("lb")
	}
	return trimZeros(strconv.FormatFloat(float64(grams)/1000, 'f', 2, 64)) + " " + p.Unit("kg")
}

// volume prints a total to the whole unit: nobody compares tonnes by the gram.
func (p printer) volume(grams int64, u Units) string {
	per := 1000.0
	if u == Pounds {
		per = 453.59237
	}
	return p.Thousands(int64(math.Round(float64(grams)/per))) + " " + p.Unit(string(u))
}

func trimZeros(s string) string {
	if !strings.Contains(s, ".") {
		return s
	}
	return strings.TrimRight(strings.TrimRight(s, "0"), ".")
}

func percentOf(basisPoints float64) string {
	return trimZeros(strconv.FormatFloat(basisPoints/100, 'f', 1, 64)) + "%"
}

func (p printer) centimetres(mm float64) string {
	return trimZeros(strconv.FormatFloat(mm/10, 'f', 1, 64)) + " " + p.Unit("cm")
}

func (p printer) distance(metres int32) string {
	if metres >= 1000 {
		return trimZeros(strconv.FormatFloat(float64(metres)/1000, 'f', 2, 64)) + " " + p.Unit("km")
	}
	return strconv.Itoa(int(metres)) + " " + p.Unit("m")
}

func duration(seconds float64) string {
	s := int(seconds)
	if s >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", s/3600, s%3600/60, s%60)
	}
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

// value prints a goal's number in its own measure.
func (p printer) value(g ReportGoal, v *float64, u Units) string {
	if v == nil {
		return ""
	}
	switch g.Metric {
	case "body_weight", "lift_1rm":
		return p.load(int64(*v), u)
	case "body_fat":
		return percentOf(*v)
	case "circumference":
		return p.centimetres(*v)
	case "distance_time":
		return duration(*v)
	case "sessions_per_week":
		return p.T("%s a week", trimZeros(strconv.FormatFloat(*v, 'f', 1, 64)))
	default:
		s := strconv.FormatInt(int64(*v), 10)
		if g.CustomUnit != "" {
			s += " " + g.CustomUnit
		}
		return s
	}
}

func (p printer) measured(m Measurement, v int32, u Units) string {
	switch m.Metric {
	case "body_weight":
		return p.load(int64(v), u)
	case "body_fat":
		return percentOf(float64(v))
	default:
		return p.centimetres(float64(v))
	}
}

// change is how far a measure moved, signed. It is not coloured good or bad:
// the page does not know which way this client is trying to go.
func (p printer) change(m Measurement, u Units) string {
	if m.From == nil {
		return ""
	}
	d := m.To - *m.From
	switch {
	case d > 0:
		return p.Signed(true, p.measured(m, d, u))
	case d < 0:
		return p.Signed(false, p.measured(m, -d, u))
	default:
		return p.T("no change")
	}
}

var siteNames = map[string]string{"waist": "Waist", "hips": "Hips", "chest": "Chest", "arm": "Arm", "thigh": "Thigh"}

// siteName writes a trainer's own site as they named it. It is stored in lower
// case, so it gets its capital back.
func (p printer) siteName(site string) string {
	if name, known := siteNames[site]; known {
		return p.T(name)
	}
	first, size := utf8.DecodeRuneInString(site)
	return string(unicode.ToUpper(first)) + site[size:]
}

func (p printer) measureName(m Measurement) string {
	switch {
	case m.Metric == "body_weight":
		return p.T("Body weight")
	case m.Metric == "body_fat":
		return p.T("Body fat")
	case m.Site != nil:
		return p.siteName(*m.Site)
	default:
		return ""
	}
}

// set writes one working set, load first: lifters read "3 × 100 kg" as three
// sets.
func (p printer) set(s RecapSet, u Units) string {
	switch {
	case s.Reps == nil && s.LoadGrams == nil:
		return p.T("done")
	case s.LoadGrams == nil || *s.LoadGrams == 0:
		if s.Reps == nil {
			return p.T("done")
		}
		return p.Count(int(*s.Reps), "reps")
	case s.Reps == nil:
		return p.load(int64(*s.LoadGrams), u)
	default:
		return fmt.Sprintf("%s × %d", p.load(int64(*s.LoadGrams), u), *s.Reps)
	}
}

var pages = pagelang.Parse("pages", pageSource, func(l pagelang.Lang) template.FuncMap {
	p := printer{l}
	return template.FuncMap{
		"load":        p.load,
		"number":      func(i int) int { return i + 1 },
		"volume":      p.volume,
		"count":       p.Count,
		"month":       func(d dates.Date) string { return p.Month(d.Time()) },
		"goalTitle":   p.title,
		"goalValue":   p.value,
		"distance":    func(metres *int32) string { return p.distance(*metres) },
		"shipped":     p.Shipped,
		"siteName":    func(s *string) string { return p.siteName(*s) },
		"measureName": p.measureName,
		"measured":    p.measured,
		"change":      p.change,
		"full":        func(percent *int) bool { return *percent == 100 },
		"set":         p.set,
	}
})

const pageSource = `
{{define "head"}}<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<!-- Someone's training record must not end up in a search index or a cache. -->
<meta name="robots" content="noindex, nofollow, noarchive">
<style>
  :root {
    color-scheme: light dark;
    --bg:#f2f2f7; --card:#ffffff; --ink:#14171f; --muted:#5d6470; --line:#e4e7ec;
    --accent:#0062cc; --good:#067647; --gold:#8a5a00; --track:#e4e7ec;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0f1115; --card:#1a1d24; --ink:#e9ecf1; --muted:#a3acba; --line:#2b303b;
            --accent:#6cb0ff; --good:#5fd49a; --gold:#ffcf66; --track:#2b303b; }
  }
  /* Arabic letters join; space between them breaks the words. */
  :root[dir=rtl] * { letter-spacing:0; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px 16px 40px; background:var(--bg); color:var(--ink);
         font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  main { max-width:600px; margin:0 auto; }
  header { padding:4px 4px 0; }
  .by { font-size:14px; font-weight:600; color:var(--accent); margin:0; }
  h1 { font-size:28px; line-height:1.2; margin:4px 0; letter-spacing:-.01em; }
  h2 { font-size:19px; margin:28px 4px 10px; }
  h3 { font-size:16px; margin:0; overflow-wrap:anywhere; }
  p { margin:0; }
  .muted { color:var(--muted); font-size:14px; }
  .card { background:var(--card); border-radius:16px; padding:16px; margin-top:12px; }
  .words { white-space:pre-line; overflow-wrap:anywhere; }
  .stats { display:flex; gap:12px; margin-top:16px; }
  .stats .card { flex:1; margin:0; padding:14px 8px; text-align:center; }
  .stats b { display:block; font-size:22px; line-height:1.25; font-variant-numeric:tabular-nums; }
  .list { padding:0 16px; }
  .row { padding:12px 0; border-top:1px solid var(--line); }
  .row:first-child { border-top:0; }
  .pair { display:flex; justify-content:space-between; align-items:baseline; gap:16px; }
  .pair > :last-child { text-align:end; white-space:nowrap; font-variant-numeric:tabular-nums; }
  ol { list-style:none; margin:8px 0 0; padding:0; }
  ol li { padding:3px 0; font-variant-numeric:tabular-nums; }
  ol .n { display:inline-block; min-width:52px; color:var(--muted); font-size:14px; }
  .note { margin-top:6px; padding-inline-start:10px; border-inline-start:3px solid var(--line);
          color:var(--muted); font-size:15px; }
  .up { color:var(--good); font-weight:600; }
  .pr { color:var(--gold); font-weight:600; font-size:14px; }
  .bar { height:8px; border-radius:4px; background:var(--track); overflow:hidden; margin:10px 0 8px; }
  .bar i { display:block; height:100%; border-radius:4px; background:var(--accent); }
  .bar.done i { background:var(--good); }
  footer { margin-top:28px; text-align:center; }
  @media print {
    body { background:#fff; padding:0; }
    .card { border:1px solid var(--line); break-inside:avoid; }
    .bar, .bar i { print-color-adjust:exact; -webkit-print-color-adjust:exact; }
  }
</style>{{end}}

{{define "records"}}{{if .Records}}
  <section>
    <h2>{{t "New personal records"}}</h2>
    <div class="card list">
      {{range .Records}}
      <div class="row pair">
        <div>
          <h3 dir="auto">{{shipped .Exercise}}</h3>
          <p class="muted">{{t "Estimated max %s, up from %s" (load .E1RMGrams $.Units) (load .PreviousE1RMGrams $.Units)}}</p>
        </div>
        <span class="pr">{{load .LoadGrams $.Units}} × {{.Reps}}</span>
      </div>
      {{end}}
    </div>
  </section>
{{end}}{{end}}

{{define "message"}}{{if .Message}}
  <section class="card"><p class="words" dir="auto">{{.Message}}</p></section>
{{end}}{{end}}

{{define "footer"}}
  <footer class="muted">{{say "Questions? Reply to %s directly." .BusinessName}}</footer>
{{end}}

{{define "recap"}}<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>{{template "head"}}
<!-- What a chat app previews: who it is from, never whose training it is. -->
<title>{{t "Workout recap — %s" .BusinessName}}</title>
<meta property="og:title" content="{{t "Workout recap from %s" .BusinessName}}">
</head>
<body>
<main>
  <header>
    <p class="by" dir="auto">{{.BusinessName}}</p>
    <h1>{{if .ClientFirstName}}{{say "Nice work, %s" .ClientFirstName}}{{else}}{{t "Nice work"}}{{end}}</h1>
    <p class="muted">{{t "Workout on %s" (day .PerformedOn)}}</p>
  </header>
  {{template "message" .}}
  <div class="stats">
    <div class="card"><b>{{.Sets}}</b><span class="muted">{{if eq .Sets 1}}{{t "set"}}{{else}}{{t "sets"}}{{end}}</span></div>
    {{if .VolumeGrams}}<div class="card"><b>{{volume .VolumeGrams .Units}}</b><span class="muted">{{t "lifted"}}</span></div>{{end}}
    {{with .DurationMinutes}}<div class="card"><b>{{count . "minutes"}}</b><span class="muted">{{t "training"}}</span></div>{{end}}
  </div>
  {{template "records" .}}
  <section>
    <h2>{{t "Exercises"}}</h2>
    <div class="card list">
      {{range .Exercises}}
      <div class="row">
        <h3 dir="auto">{{shipped .Name}}</h3>
        {{with .Note}}<p class="note words" dir="auto">{{.}}</p>{{end}}
        <ol>
          {{range $i, $s := .Sets}}<li><span class="n">{{t "Set %d" (number $i)}}</span>{{set $s $.Units}}
            {{with $s.Note}}<p class="note words" dir="auto">{{.}}</p>{{end}}</li>
          {{end}}
        </ol>
      </div>
      {{end}}
    </div>
  </section>
  {{template "footer" .}}
</main>
</body>
</html>{{end}}

{{define "report"}}<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>{{template "head"}}
<title>{{t "Progress report — %s" .BusinessName}}</title>
<meta property="og:title" content="{{t "Progress report from %s" .BusinessName}}">
</head>
<body>
<main>
  <header>
    <p class="by" dir="auto">{{.BusinessName}}</p>
    <h1>{{if .ClientFirstName}}{{say "%s’s %s" .ClientFirstName (month .From)}}{{else}}{{month .From}}{{end}}</h1>
    <p class="muted">{{if .Complete}}{{t "Your month in training"}}{{else}}{{t "Your month so far, up to %s" (day .To)}}{{end}}</p>
  </header>
  {{template "message" .}}
  <div class="stats">
    {{if .Attendance.Counted}}
    <div class="card"><b>{{t "%d of %d" .Attendance.Attended .Attendance.Counted}}</b><span class="muted">{{t "sessions attended"}}</span></div>
    {{end}}
    <div class="card"><b>{{.Training.Workouts}}</b><span class="muted">{{if eq .Training.Workouts 1}}{{t "workout"}}{{else}}{{t "workouts"}}{{end}}</span></div>
    {{if .Training.VolumeGrams}}
    <div class="card"><b>{{volume .Training.VolumeGrams .Units}}</b><span class="muted">{{t "lifted in %s" (count .Training.Sets "sets")}}</span></div>
    {{end}}
  </div>
  {{template "records" .}}
  {{if .Goals}}
  <section>
    <h2>{{t "Goals"}}</h2>
    <div class="card list">
      {{range .Goals}}
      <div class="row">
        <div class="pair">
          <h3 dir="auto">{{goalTitle .}}</h3>
          {{if .AchievedOn}}<span class="up">{{t "Achieved"}}</span>{{else if .Percent}}<span>{{.Percent}}%</span>{{end}}
        </div>
        {{with .Percent}}<div class="bar{{if full .}} done{{end}}" aria-hidden="true"><i style="width:{{.}}%"></i></div>{{end}}
        <p class="muted">
          {{- with .Exercise}}{{say "%s, estimated max" (shipped .)}} · {{end -}}
          {{- with .DistanceMetres}}{{distance .}} · {{end -}}
          {{- with .Site}}<bdi>{{siteName .}}</bdi> · {{end -}}
          {{- if .Current}}{{t "Now %s" (goalValue . .Current $.Units)}}{{else}}{{t "Not measured yet"}}{{end -}}
          {{- if .Start}} · {{t "started at %s" (goalValue . .Start $.Units)}}{{end -}}
          {{- if .Target}} · {{t "target %s" (goalValue . .Target $.Units)}}{{end -}}
          {{- if .AchievedOn}} · {{t "achieved %s" (day .AchievedOn)}}{{else if .TargetDate}} {{t "by %s" (day .TargetDate)}}{{end -}}
        </p>
      </div>
      {{end}}
    </div>
  </section>
  {{end}}
  {{if .Measurements}}
  <section>
    <h2>{{t "Measurements"}}</h2>
    <div class="card list">
      {{range .Measurements}}
      <div class="row pair">
        <div>
          <h3 dir="auto">{{measureName .}}</h3>
          {{if .FromOn}}<p class="muted">{{t "%s on %s" (measured . .From $.Units) (day .FromOn)}}</p>{{else}}<p class="muted">{{t "First reading"}}</p>{{end}}
        </div>
        <div>{{measured . .To $.Units}}{{with change . $.Units}}<br><span class="muted">{{.}}</span>{{end}}</div>
      </div>
      {{end}}
    </div>
  </section>
  {{end}}
  {{template "footer" .}}
</main>
</body>
</html>{{end}}

{{define "gone"}}<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>{{template "head"}}<title>{{t "This link has closed"}}</title></head>
<body>
<main>
  <header>
    <h1>{{t "This link has closed"}}</h1>
    <p>{{t "Your trainer may have sent a newer one, or it has expired. Ask them to send it again."}}</p>
  </header>
</main>
</body>
</html>{{end}}
`

// privatePage sets the headers every shared page needs: the address is an
// unguessable secret, so it must not be cached by a proxy, indexed, or leaked
// through a Referer.
func privatePage(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store, private")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	w.Header().Set("Referrer-Policy", "no-referrer")
	// The answer depends on who is asking, browser or app, and a closed link
	// says so in the browser's language.
	w.Header().Set("Vary", "Accept, Accept-Language")
}

// render builds the whole page before sending any of it, so a fault is an
// error rather than half a page.
func render(w http.ResponseWriter, r *http.Request, status int, lang pagelang.Lang, name string, data any) {
	var page bytes.Buffer
	if err := pages.Execute(&page, lang, name, data); err != nil {
		logger.From(r.Context()).ErrorContext(r.Context(), "rendering shared page failed", "page", name, "error", err)
		httpx.Error(w, r, errs.Internal(err, "render shared page"))
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(page.Bytes())
}
