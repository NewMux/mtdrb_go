// Package exports writes the books as spreadsheets, for the accountant or for
// a trainer leaving.
//
// Every file opens in Excel as it is: UTF-8 with a byte-order mark (without
// one Excel reads an Arabic name as mojibake), ISO dates, and each amount
// twice, as a decimal in the currency's own precision and as whole minor
// units for a program to read. A correction is a row of its own with a
// negative amount, on the date of what it corrects, as in the ledger, so a
// column always adds up to the same figure the app reports.
package exports

import (
	"bytes"
	"encoding/csv"
	"strconv"
	"strings"
	"time"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
)

const byteOrderMark = "\ufeff"

// sheet builds one CSV document in memory, so a query that fails half-way is
// an error response rather than a truncated file that looks complete.
type sheet struct {
	buf bytes.Buffer
	csv *csv.Writer
}

func newSheet(header ...string) *sheet {
	s := &sheet{}
	s.buf.WriteString(byteOrderMark)
	s.csv = csv.NewWriter(&s.buf)
	// RFC 4180, and what Excel on Windows expects.
	s.csv.UseCRLF = true
	s.row(header...)
	return s
}

// row writes one record. A bytes.Buffer cannot fail, and csv.Writer keeps the
// first error for Flush to report anyway.
func (s *sheet) row(cells ...string) { _ = s.csv.Write(cells) }

func (s *sheet) bytes() ([]byte, error) {
	s.csv.Flush()
	return s.buf.Bytes(), s.csv.Error()
}

// text is a cell holding something a person typed.
//
// A cell that starts with =, +, - or @ is a formula to a spreadsheet, and a
// client who names themselves `=HYPERLINK(...)` would have it run on the
// accountant's machine. A leading apostrophe makes it text; the same rule
// catches a phone number used as a payment reference, which Excel would
// otherwise turn into a sum.
func text(v string) string {
	trimmed := strings.TrimLeft(v, " \t\r\n")
	if trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
		return "'" + v
	}
	if v != "" && strings.ContainsRune("\t\r", rune(v[0])) {
		return "'" + v
	}
	return v
}

func date(t *time.Time) string {
	if t == nil {
		return ""
	}
	return dates.Of(*t).String()
}

func amount(minor int64, currency string) string { return money.Decimal(minor, currency) }

func whole(n int64) string { return strconv.FormatInt(n, 10) }
