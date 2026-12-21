package dashboard

import (
	"testing"
	"time"
)

func TestWeekEndIsTheStartOfThePracticesNextWeek(t *testing.T) {
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Skip("no zone database:", err)
	}
	day := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

	cases := []struct {
		name  string
		today time.Time
		start time.Weekday
		want  time.Time
	}{
		{"Monday in a Monday week runs to next Monday", day(2026, 3, 9), time.Monday, day(2026, 3, 16)},
		{"Wednesday in a Monday week", day(2026, 3, 11), time.Monday, day(2026, 3, 16)},
		{"Sunday is the last day of a Monday week", day(2026, 3, 15), time.Monday, day(2026, 3, 16)},
		{"Saturday is the last day of a Sunday week", day(2026, 3, 14), time.Sunday, day(2026, 3, 15)},
		{"Sunday starts a Sunday week", day(2026, 3, 15), time.Sunday, day(2026, 3, 22)},
		{"Friday in a Saturday week", day(2026, 3, 13), time.Saturday, day(2026, 3, 14)},
	}
	for _, tc := range cases {
		if got := weekEnd(tc.today, tc.start); !got.Equal(tc.want) {
			t.Errorf("%s: weekEnd(%s) = %s, want %s", tc.name, tc.today.Format("Mon 2006-01-02"), got, tc.want)
		}
	}

	// The week that holds the spring clock change still ends at midnight.
	today := time.Date(2026, 3, 25, 0, 0, 0, 0, berlin) // Wednesday; clocks change on Sunday 29th
	if got, want := weekEnd(today, time.Monday), time.Date(2026, 3, 30, 0, 0, 0, 0, berlin); !got.Equal(want) {
		t.Errorf("across the clock change: %s, want %s", got, want)
	}
}
