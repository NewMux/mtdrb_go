package billing

import (
	"testing"
	"time"
)

func day(s string) time.Time {
	t, err := time.Parse(time.DateOnly, s)
	if err != nil {
		panic(err)
	}
	return t
}

// The app shows the same dates before anything is saved: these are the ones
// app/src/__tests__/recurring.test.ts checks too.
func TestNextFrom(t *testing.T) {
	ends := day("2026-04-01")
	for _, tc := range []struct {
		name, start string
		cadence     Cadence
		every       int
		ends        *time.Time
		from, want  string
	}{
		{"the first is the start", "2026-03-10", CadenceMonthly, 1, nil, "2026-03-01", "2026-03-10"},
		{"on the day itself", "2026-01-10", CadenceMonthly, 1, nil, "2026-03-10", "2026-03-10"},
		{"the 31st in a short month", "2026-01-31", CadenceMonthly, 1, nil, "2026-02-01", "2026-02-28"},
		{"and back to the 31st after it", "2026-01-31", CadenceMonthly, 1, nil, "2026-03-01", "2026-03-31"},
		{"a leap year", "2027-12-31", CadenceMonthly, 2, nil, "2028-01-01", "2028-02-29"},
		{"every quarter", "2026-01-15", CadenceMonthly, 3, nil, "2026-04-16", "2026-07-15"},
		{"every two weeks", "2026-03-02", CadenceWeekly, 2, nil, "2026-03-03", "2026-03-16"},
		{"years on", "2016-02-29", CadenceWeekly, 1, nil, "2026-03-04", "2026-03-09"},
		{"the last day counts", "2026-03-01", CadenceMonthly, 1, &ends, "2026-03-02", "2026-04-01"},
		{"after the end", "2026-03-01", CadenceMonthly, 1, &ends, "2026-04-02", ""},
	} {
		got := nextFrom(day(tc.start), tc.cadence, tc.every, tc.ends, day(tc.from))
		if got == nil {
			if tc.want != "" {
				t.Errorf("%s: ended, want %s", tc.name, tc.want)
			}
			continue
		}
		if got.Format(time.DateOnly) != tc.want {
			t.Errorf("%s: %s, want %q", tc.name, got.Format(time.DateOnly), tc.want)
		}
	}
}
