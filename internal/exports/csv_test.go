package exports

import "testing"

func TestTypedCellsCannotRunAsFormulas(t *testing.T) {
	for in, want := range map[string]string{
		"":                  "",
		"Dana Rivers":       "Dana Rivers",
		"سارة":              "سارة",
		"=1+1":              "'=1+1",
		"+971 50 123":       "'+971 50 123",
		"-20% offer":        "'-20% offer",
		"@import":           "'@import",
		"  =1+1":            "'  =1+1",
		"\t=1+1":            "'\t=1+1",
		"\tindented":        "'\tindented",
		"rent = May + June": "rent = May + June",
	} {
		if got := text(in); got != want {
			t.Errorf("text(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAmountsKeepTheCurrencysPrecision(t *testing.T) {
	for _, c := range []struct {
		minor    int64
		currency string
		want     string
	}{{50000, "AED", "500.00"}, {12500, "KWD", "12.500"}, {-1005, "BHD", "-1.005"}, {3000, "JPY", "3000"}} {
		if got := amount(c.minor, c.currency); got != c.want {
			t.Errorf("amount(%d, %s) = %s, want %s", c.minor, c.currency, got, c.want)
		}
	}
}
