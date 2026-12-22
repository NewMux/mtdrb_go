package billing

import "testing"

func TestVATInsideAPrice(t *testing.T) {
	for _, c := range []struct {
		amount int64
		rate   int
		want   int64
	}{
		{10500, 500, 500},   // 105.00 with 5%: 100.00 and 5.00
		{11500, 1500, 1500}, // the Saudi rate
		{100, 500, 5},       // 4.76 rounds up
		{10, 500, 0},        // 0.476 rounds down
		{21, 500, 1},        // exactly 1
		{63, 20000 / 2, 32}, // 31.5: half goes up
		{12345, 0, 0},       // registered, at zero
		{0, 500, 0},         // nothing charged
		{9_000_000_000_000_000, 500, 428571428571429}, // past an int64 on the way
	} {
		if got := vatIn(c.amount, c.rate); got != c.want {
			t.Errorf("vatIn(%d, %d) = %d, want %d", c.amount, c.rate, got, c.want)
		}
	}
}

// A price quoted before VAT has the tax put on by the app, rounded once. What
// is taken back out has to be the price that was quoted, whatever the figures.
func TestVATPutOnComesBackOff(t *testing.T) {
	for _, rate := range []int{0, 500, 750, 1000, 1500, 1900, 2500} {
		for net := int64(1); net < 3000; net++ {
			gross := net + (2*net*int64(rate)+10_000)/20_000
			if got := gross - vatIn(gross, rate); got != net {
				t.Fatalf("%d at %d became %d, and came back as %d", net, rate, gross, got)
			}
		}
	}
}
