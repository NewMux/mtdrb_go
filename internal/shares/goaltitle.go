package shares

import (
	"math"

	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
)

// The app writes most goal titles itself ("Lose 6 kg") in whatever language
// the trainer was reading, and stores the words. A page in the other language
// has to say them again. As in the app (goalTitle in app/src/features/goals.ts),
// the app's own titles are told apart by writing them again: the same goal in
// the same words, in either language and either unit. Anything else is the
// trainer's own, and is left as typed.

// titleKinds are the titles of a goal with no number to aim for. The one about
// coming back from an injury never reaches a page.
var titleKinds = []string{
	"Lose weight", "Build muscle", "Get stronger", "Build endurance", "Move better",
	"Get healthier", "Sport performance", "Something else",
}

// title is a goal's title in the page's language.
func (p printer) title(g ReportGoal) string {
	for _, l := range pagelang.All {
		if g.Target == nil {
			for _, kind := range titleKinds {
				if l.T(kind) == g.Title {
					return p.T(kind)
				}
			}
			continue
		}
		for _, u := range []Units{Kilograms, Pounds} {
			// The starting point may be one worked out from the readings
			// since, which the title was written without.
			for _, start := range []*float64{g.Start, nil} {
				if (printer{l}).suggest(g, start, u) == g.Title {
					return p.suggest(g, start, u)
				}
			}
		}
	}
	return g.Title
}

// suggest is suggestTitle in the app.
func (p printer) suggest(g ReportGoal, start *float64, u Units) string {
	target := *g.Target
	switch g.Metric {
	case "body_weight":
		if start != nil && *start != target {
			by := p.load(int64(math.Abs(*start-target)), u)
			if target < *start {
				return p.T("Lose %s", by)
			}
			return p.T("Gain %s", by)
		}
		return p.T("Reach %s", p.load(int64(target), u))
	case "body_fat":
		return p.T("Body fat to %s", percentOf(target))
	case "lift_1rm":
		if g.Exercise == nil {
			return ""
		}
		return p.Shipped(*g.Exercise) + " " + p.load(int64(target), u)
	case "sessions_per_week":
		return p.Count(int(target), "trains")
	case "circumference":
		if g.Site == nil {
			return ""
		}
		return p.T("%s to %s", p.siteName(*g.Site), p.centimetres(target))
	case "distance_time":
		if g.DistanceMetres == nil {
			return ""
		}
		return p.T("%s under %s", p.distance(*g.DistanceMetres), duration(target))
	case "custom":
		return p.T("Reach %s", p.value(g, &target, u))
	default:
		return ""
	}
}
