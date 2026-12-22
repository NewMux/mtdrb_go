package shares

import (
	"math"
	"strings"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
)

// What the two pages say. Like PublicInvoice, both are assembled field by
// field rather than by reusing the domain types: a field added to a workout or
// a goal later must not appear on a client's page by default. Nothing here
// identifies the client beyond a first name, and nothing medical has a place
// to go.

// Units are the ones the trainer reads loads and weights in; the stored
// integers never change, only how the page prints them.
type Units string

// The units a page can be printed in.
const (
	Kilograms Units = "kg"
	Pounds    Units = "lb"
)

// Heading is what every shared page opens with.
type Heading struct {
	BusinessName    string `json:"business_name"`
	ClientFirstName string `json:"client_first_name"`
	// Message is the trainer's own words to the client.
	Message string `json:"message"`
	Units   Units  `json:"units"`
}

// Recap is one finished workout.
type Recap struct {
	Heading
	PerformedOn     dates.Date      `json:"performed_on"`
	DurationMinutes *int            `json:"duration_minutes"`
	Sets            int             `json:"sets"`
	VolumeGrams     int64           `json:"volume_grams"`
	Exercises       []RecapExercise `json:"exercises"`
	Records         []Record        `json:"records"`
}

// RecapExercise is one exercise and its working sets, in the order done.
type RecapExercise struct {
	Name string     `json:"name"`
	Sets []RecapSet `json:"sets"`
	// Note is empty unless the trainer chose to include their notes.
	Note string `json:"note"`
}

// RecapSet is one working set. A bodyweight set has no load.
type RecapSet struct {
	Reps      *int32 `json:"reps"`
	LoadGrams *int32 `json:"load_grams"`
	Note      string `json:"note"`
}

// Record is a lift whose best estimated one-rep max beat everything before it.
type Record struct {
	Exercise          string `json:"exercise"`
	LoadGrams         int64  `json:"load_grams"`
	Reps              int32  `json:"reps"`
	E1RMGrams         int64  `json:"e1rm_grams"`
	PreviousE1RMGrams int64  `json:"previous_e1rm_grams"`
}

// Report is one client's month.
type Report struct {
	Heading
	From dates.Date `json:"from"`
	To   dates.Date `json:"to"`
	// Complete is false while the month is still running, so the page can say
	// "so far" rather than letting a half month read as a quiet one.
	Complete     bool          `json:"complete"`
	Attendance   Attendance    `json:"attendance"`
	Training     Training      `json:"training"`
	Records      []Record      `json:"records"`
	Goals        []ReportGoal  `json:"goals"`
	Measurements []Measurement `json:"measurements"`
}

// Attendance is sessions attended out of those that counted: attended, missed
// or cancelled late. A session cancelled in good time counts against nobody.
type Attendance struct {
	Attended int `json:"attended"`
	Counted  int `json:"counted"`
}

// Training is what was lifted, in workouts finished in the period.
type Training struct {
	Workouts    int   `json:"workouts"`
	Sets        int   `json:"sets"`
	VolumeGrams int64 `json:"volume_grams"`
}

// ReportGoal is a goal and where it stood at the end of the period.
//
// It carries no pace: "behind" is a prompt for the trainer, not a verdict to
// send to the person working on it.
type ReportGoal struct {
	Title          string  `json:"title"`
	Metric         string  `json:"metric"`
	Exercise       *string `json:"exercise"`
	Site           *string `json:"site"`
	DistanceMetres *int32  `json:"distance_metres"`
	CustomUnit     string  `json:"custom_unit"`
	// Values are in the metric's own integer unit, except sessions a week,
	// which is an average to one decimal.
	Start      *float64    `json:"start"`
	Current    *float64    `json:"current"`
	Target     *float64    `json:"target"`
	Percent    *int        `json:"percent"`
	TargetDate *dates.Date `json:"target_date"`
	AchievedOn *dates.Date `json:"achieved_on"`
}

// Measurement is how one body measure moved: from the last reading before the
// period (or the first in it) to the last reading in it.
type Measurement struct {
	// Metric is body_weight (grams), body_fat (basis points) or
	// circumference (millimetres, at Site).
	Metric string      `json:"metric"`
	Site   *string     `json:"site"`
	From   *int32      `json:"from"`
	FromOn *dates.Date `json:"from_on"`
	To     int32       `json:"to"`
	ToOn   dates.Date  `json:"to_on"`
}

// empty reports whether a report would say nothing at all.
func (r Report) empty() bool {
	return r.Attendance.Counted == 0 && r.Training.Workouts == 0 && len(r.Records) == 0 &&
		len(r.Goals) == 0 && len(r.Measurements) == 0
}

// firstNamePrefixes are given names that are only half a name: "Abdul Rahman"
// is not called Abdul, nor "أبو بكر" called أبو.
var firstNamePrefixes = map[string]bool{
	"abd": true, "abdul": true, "abdel": true, "abdal": true, "abu": true, "umm": true,
	"عبد": true, "أبو": true, "ابو": true, "أم": true, "ام": true,
}

// firstName is how a page addresses the client. The full name stays off it: a
// forwarded link should not say who it belongs to more than it must.
func firstName(full string) string {
	parts := strings.Fields(full)
	if len(parts) == 0 {
		return ""
	}
	if len(parts) > 1 && firstNamePrefixes[strings.ToLower(parts[0])] {
		return parts[0] + " " + parts[1]
	}
	return parts[0]
}

// maxRecordReps is the most reps an estimate is trusted for. Beyond a dozen
// Epley flatters endurance into strength.
const maxRecordReps = 12

// e1rm estimates a one-rep max, by Epley, to the gram. The app shows the same
// estimate (app/src/features/insights.ts), and testdata/scenario.json holds
// the two to the same answers.
func e1rm(loadGrams int64, reps int32) int64 {
	if reps <= 0 || loadGrams <= 0 {
		return 0
	}
	if reps == 1 {
		return loadGrams
	}
	return int64(math.Round(float64(loadGrams) * (1 + float64(reps)/30)))
}

// lift is one set that can hold a record.
type lift struct {
	exercise  string
	name      string
	workout   string
	on        time.Time
	reps      int32
	loadGrams int64
}

// records finds the lifts whose best set among `now` beats everything in
// `before`. A lift with no history is not a record: there was nothing to beat.
func records(before, now []lift) []Record {
	previous := map[string]int64{}
	for _, l := range before {
		previous[l.exercise] = max(previous[l.exercise], e1rm(l.loadGrams, l.reps))
	}
	best := map[string]int64{}
	top := map[string]lift{}
	order := []string{}
	for _, l := range now {
		if _, seen := best[l.exercise]; !seen {
			order = append(order, l.exercise)
		}
		if est := e1rm(l.loadGrams, l.reps); est > best[l.exercise] {
			best[l.exercise], top[l.exercise] = est, l
		}
	}
	out := []Record{}
	for _, id := range order {
		// More than a gram, so rounding a load entered in pounds is not a win.
		if prev, ok := previous[id]; ok && best[id] > prev+1 {
			l := top[id]
			out = append(out, Record{
				Exercise: l.name, LoadGrams: l.loadGrams, Reps: l.reps,
				E1RMGrams: best[id], PreviousE1RMGrams: prev,
			})
		}
	}
	return out
}
