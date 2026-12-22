package billing

import (
	"context"
	"math/big"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// VAT on an invoice.
//
// One rule, everywhere: a price on an invoice is what the client pays, VAT
// included. A practice that quotes "plus VAT" has the tax put on before the
// price reaches the invoice (the app's chargedMinor), so an invoice's total is
// never a surprise and never moves between draft and issue.
//
// The split is worked out per line, on the line's whole amount and not on one
// unit of it, and rounded once, half up to the minor unit:
//
//	vat = round(amount × rate / (100% + rate))
//	net = amount − vat
//
// An invoice's net and VAT are the sums of its lines'. Rounding each line and
// adding up, rather than rounding the total, is what lets the client check the
// lines against the foot of the page.
//
// It is frozen when the invoice is issued. A change of rate, or a practice
// registering later, never touches what has already been sent. This records
// and prints the tax; it is not an e-invoicing format for any country.

// vatTerms is what a registered practice's invoices carry.
type vatTerms struct {
	RateBP int
	Number *string
}

// vatIn is the VAT inside an amount that includes it.
//
// In big integers: a long invoice in a three-decimal currency, times the
// rate, is within an int64's reach but not comfortably.
func vatIn(amountMinor int64, rateBP int) int64 {
	num := new(big.Int).Mul(big.NewInt(amountMinor), big.NewInt(int64(rateBP)))
	den := big.NewInt(int64(10_000 + rateBP))
	// Half up: add half the divisor, then divide down. Amounts are never negative.
	num.Mul(num, big.NewInt(2)).Add(num, den)
	return num.Div(num, den.Mul(den, big.NewInt(2))).Int64()
}

// vatTermsFor answers nil when the practice is not registered: its invoices
// say nothing about VAT, which is different from charging it at zero.
func (s *Service) vatTermsFor(ctx context.Context, tx pgx.Tx, tenantID ids.ID) (*vatTerms, error) {
	var registered bool
	var t vatTerms
	if err := tx.QueryRow(ctx, `SELECT vat_registered, vat_rate_bp, trn FROM tenants WHERE id = $1`, tenantID).
		Scan(&registered, &t.RateBP, &t.Number); err != nil {
		return nil, errs.Internal(err, "load VAT registration")
	}
	if !registered {
		return nil, nil
	}
	return &t, nil
}

// freezeVAT splits a draft's lines and stores the split on them. The invoice's
// own figures are returned for Issue to store with the number.
func (s *Service) freezeVAT(ctx context.Context, tx pgx.Tx, terms *vatTerms, lines []InvoiceLine) (net, vat *int64, err error) {
	if terms == nil {
		return nil, nil, nil
	}
	var netSum, vatSum int64
	for i := range lines {
		l := &lines[i]
		v := vatIn(l.AmountMinor, terms.RateBP)
		n, rate := l.AmountMinor-v, terms.RateBP
		l.NetMinor, l.VATMinor, l.VATRateBP = &n, &v, &rate
		netSum, vatSum = netSum+n, vatSum+v
		if _, err := tx.Exec(ctx,
			`UPDATE invoice_lines SET net_minor = $2, vat_minor = $3, vat_rate_bp = $4 WHERE id = $1`,
			l.ID, n, v, rate); err != nil {
			return nil, nil, errs.Internal(err, "store line VAT")
		}
	}
	return &netSum, &vatSum, nil
}

// earned is the part of a line that is, or will be, the practice's own.
func (l InvoiceLine) earned() int64 {
	if l.NetMinor != nil {
		return *l.NetMinor
	}
	return l.AmountMinor
}
