// Package pagelang is the languages a page that a client opens is written in:
// English, or Arabic laid out from right to left.
//
// The app writes its messages in the client's language; the page behind the
// link in one follows. A page is one template for both. Its words are looked
// up by their English, so what the page says can be read where it is laid
// out, and a test fails on a sentence with no Arabic.
//
// Figures and dates come out as the app shows them (app/src/ui/format.ts,
// app/src/i18n): the UAE's month names, the Gregorian calendar, Latin digits.
// internal/shares/testdata/arabic.json holds the two to the same answers.
//
// The hosted legal pages are not here on purpose: legal text needs a human
// translator, not a table in the source.
package pagelang

import (
	"context"
	_ "embed" // for the tables of names below
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/platform/dates"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
)

// Lang is a language a page can be written in.
type Lang string

// The languages there are. They are the app's.
const (
	English Lang = "en"
	Arabic  Lang = "ar"
)

// All is every language, for a caller that prepares one of something each.
var All = []Lang{English, Arabic}

// Valid reports whether a stored or typed code is a language there are pages in.
func Valid(code string) bool { return code == string(English) || code == string(Arabic) }

// ForClient is the language to write to a client in: their own when the
// trainer chose one, otherwise the practice's.
//
// It is read when the page opens rather than kept with the link, so choosing
// a language corrects the links already sent. A practice that set its
// documents to Arabic meant it; the column's English default says nothing, so
// after that the practice's own language decides.
func ForClient(ctx context.Context, tx pgx.Tx, clientID ids.ID) (Lang, error) {
	var code string
	if err := tx.QueryRow(ctx, `
		SELECT coalesce(c.language, CASE WHEN t.document_language = 'ar' THEN 'ar' END, t.language)
		  FROM clients c JOIN tenants t ON t.id = c.tenant_id
		 WHERE c.id = $1`, clientID).Scan(&code); err != nil {
		return English, errs.Internal(err, "load the client's language")
	}
	if code == string(Arabic) {
		return Arabic, nil
	}
	return English, nil
}

// Asked is the language a browser asks for first, for a page with nobody
// behind it to ask about: a link that has closed.
func Asked(acceptLanguage string) Lang {
	first, _, _ := strings.Cut(acceptLanguage, ",")
	if primary, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(first)), "-"); strings.HasPrefix(primary, "ar") {
		return Arabic
	}
	return English
}

// Dir is the way the page is laid out.
func (l Lang) Dir() string {
	if l == Arabic {
		return "rtl"
	}
	return "ltr"
}

// T is a sentence in the page's language, by its English. "Paid|row" is the
// English "Paid" with a note telling it from another one that Arabic words
// differently.
func (l Lang) T(english string, args ...any) string {
	return fmt.Sprintf(l.words(english), args...)
}

func (l Lang) words(english string) string {
	if l == Arabic {
		if ar, ok := arabic[english]; ok {
			return ar
		}
	}
	en, _, _ := strings.Cut(english, "|")
	return en
}

// say is T for a sentence with names in it. Each is escaped and set apart, so
// that a name in one script cannot rearrange a sentence in the other.
func (l Lang) say(english string, args ...any) template.HTML {
	held := make([]any, len(args))
	for i, a := range args {
		// A template passes an optional word as it is held, by pointer, and
		// Sprint would print where it is instead of what it says.
		if p, ok := a.(*string); ok && p != nil {
			a = *p
		}
		held[i] = "<bdi>" + template.HTMLEscapeString(fmt.Sprint(a)) + "</bdi>"
	}
	return template.HTML(fmt.Sprintf(template.HTMLEscapeString(l.words(english)), held...)) //nolint:gosec // every argument is escaped above.
}

// Count is a number and what is being counted: "8 sets", "3 مجموعات".
func (l Lang) Count(n int, noun string) string {
	forms := nouns[l][noun]
	form := forms[pluralCategory(l, n)]
	return strings.ReplaceAll(form, "#", thousands(int64(n)))
}

// pluralCategory follows app/src/i18n/plural.ts.
func pluralCategory(l Lang, n int) string {
	if l != Arabic {
		if n == 1 {
			return "one"
		}
		return "other"
	}
	switch lastTwo := n % 100; {
	case n == 0:
		return "zero"
	case n == 1:
		return "one"
	case n == 2:
		return "two"
	case lastTwo >= 3 && lastTwo <= 10:
		return "few"
	case lastTwo >= 11:
		return "many"
	default:
		return "other"
	}
}

func thousands(n int64) string {
	s := strconv.FormatInt(n, 10)
	for i := len(s) - 3; i > 0 && s[i-1] != '-'; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

// Thousands is a whole number, grouped as both languages group it here.
func (l Lang) Thousands(n int64) string { return thousands(n) }

// Unit is the short word for a measure: "kg", "كغ".
func (l Lang) Unit(unit string) string {
	if l == Arabic {
		return unitsAr[unit]
	}
	return unit
}

var unitsAr = map[string]string{"kg": "كغ", "lb": "رطل", "cm": "سم", "km": "كم", "m": "م"}

// LTR keeps a run of figures in its order inside an Arabic sentence, as the
// app's ltr() does.
func (l Lang) LTR(s string) string {
	if l != Arabic || s == "" {
		return s
	}
	return "\u2066" + s + "\u2069"
}

var leadingFigure = regexp.MustCompile(`^[\d.,]+%?`)

// Signed is a change with its sign, held together so that Arabic does not put
// the minus after the number.
func (l Lang) Signed(positive bool, amount string) string {
	sign := "−"
	if positive {
		sign = "+"
	}
	figure := leadingFigure.FindString(amount)
	return l.LTR(sign+figure) + amount[len(figure):]
}

//go:embed currency_ar.json
var currencyJSON []byte

//go:embed library_ar.json
var libraryJSON []byte

var (
	currencyAr = table(currencyJSON)
	libraryAr  = table(libraryJSON)
)

func table(raw []byte) map[string]string {
	var out map[string]string
	if err := json.Unmarshal(raw, &out); err != nil {
		panic(err) // built into the binary, so a test run finds it
	}
	return out
}

// Shipped is a name from the exercise library in the page's language.
// Anything a trainer typed comes back untouched. The table is a copy of the
// app's (app/src/i18n/library.ts), which a test there holds it to.
func (l Lang) Shipped(name string) string {
	if l == Arabic {
		if ar, ok := libraryAr[name]; ok {
			return ar
		}
	}
	return name
}

const nbsp = "\u00a0"

// Money prints an amount: "500.00 AED", or in Arabic as the app does there,
// "1,234.500 د.ب.".
func (l Lang) Money(minor int64, currency string) string {
	if l != Arabic {
		return money.Format(minor, currency)
	}
	code := strings.ToUpper(strings.TrimSpace(currency))
	number := money.Decimal(max(minor, -minor), code)
	whole, fraction, has := strings.Cut(number, ".")
	n, _ := strconv.ParseInt(whole, 10, 64)
	number = thousands(n)
	if has {
		number += "." + fraction
	}
	if minor < 0 {
		number = "\u200e-" + number
	}
	symbol, ok := currencyAr[code]
	if !ok {
		symbol = code
	}
	return "\u200f" + number + nbsp + symbol
}

var monthsAr = [...]string{
	"يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
}

// Month is "November 2026".
func (l Lang) Month(t time.Time) string {
	if l == Arabic {
		return monthsAr[t.Month()-1] + " " + strconv.Itoa(t.Year())
	}
	return t.Format("January 2006")
}

// Day is "9 November 2026", from any of the ways a day is held. Nothing for
// no day.
func (l Lang) Day(d any) string {
	var t time.Time
	switch v := d.(type) {
	case dates.Date:
		t = v.Time()
	case *dates.Date:
		if v == nil {
			return ""
		}
		t = v.Time()
	case time.Time:
		t = v
	case *time.Time:
		if v == nil {
			return ""
		}
		t = *v
	default:
		return ""
	}
	return strconv.Itoa(t.Day()) + " " + l.Month(t)
}

// Page is one layout, ready in every language.
type Page map[Lang]*template.Template

// Parse prepares a layout. Beside its own functions it can use t (a sentence
// by its English), say (one with names in it), lang and dir.
func Parse(name, source string, funcs func(Lang) template.FuncMap) Page {
	page := Page{}
	for _, l := range All {
		page[l] = template.Must(template.New(name).Funcs(template.FuncMap{
			"t": l.T, "say": l.say,
			"lang": func() string { return string(l) }, "dir": l.Dir,
			"day": l.Day, "money": l.Money,
		}).Funcs(funcs(l)).Parse(source))
	}
	return page
}

// Execute writes one of a page's templates.
func (p Page) Execute(w io.Writer, l Lang, name string, data any) error {
	t, ok := p[l]
	if !ok {
		t = p[English]
	}
	return t.ExecuteTemplate(w, name, data)
}
