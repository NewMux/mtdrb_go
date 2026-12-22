package billing

import (
	"html/template"
	"net/http"
	"strings"

	"github.com/NewMux/mtdrb_go/internal/httpx"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/logger"
	"github.com/NewMux/mtdrb_go/internal/platform/money"
	"github.com/NewMux/mtdrb_go/internal/platform/pagelang"
)

// This is the page a client opens from a WhatsApp message. It has one job:
// show what is owed and exactly how to pay it, on a phone, without an account.
//
// It is also the template PDF export will render when that ships, which is why
// the layout lives in HTML rather than in imperative drawing calls — one
// source, so the emailed PDF and the shared link cannot drift apart.

// It is written in the client's language (internal/platform/pagelang). What
// the trainer typed, and account numbers, are the same in both.

var invoiceTemplate = pagelang.Parse("invoice", invoiceSource, func(l pagelang.Lang) template.FuncMap {
	return template.FuncMap{
		"rate": func(basisPoints *int) string { return money.Percent(*basisPoints) + "%" },
		"status": func(s InvoiceStatus) string {
			return l.T(strings.ReplaceAll(string(s), "_", " "))
		},
	}
})

const invoiceSource = `<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<!-- A shared invoice must not end up in a search index or a proxy cache. -->
<meta name="robots" content="noindex, nofollow, noarchive">
<title>{{t "Invoice %s — %s" .Number .BusinessName}}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7f9; --card: #ffffff; --ink: #14171f; --muted: #5d6470;
    --line: #e4e7ec; --accent: #1f6feb; --warn: #b42318;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0f1115; --card:#171a21; --ink:#e9ecf1; --muted:#9aa3b2;
            --line:#272c36; --accent:#60a5fa; --warn:#f97066; }
  }
  /* Arabic letters join; space between them breaks the words. */
  :root[dir=rtl] * { letter-spacing:0; }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px 16px; background:var(--bg); color:var(--ink);
         font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  .sheet { max-width:640px; margin:0 auto; background:var(--card);
           border:1px solid var(--line); border-radius:14px; padding:28px; }
  header { display:flex; justify-content:space-between; align-items:flex-start;
           gap:16px; flex-wrap:wrap; margin-bottom:24px; }
  h1 { font-size:20px; margin:0 0 2px; }
  .logo { display:block; max-width:180px; max-height:64px; margin:0 0 12px; object-fit:contain; }
  .muted { color:var(--muted); font-size:14px; }
  .status { display:inline-block; padding:3px 10px; border-radius:999px;
            font-size:12px; font-weight:600; text-transform:uppercase;
            letter-spacing:.04em; border:1px solid var(--line); }
  .status.settled { color:#067647; border-color:#067647; }
  .status.overdue { color:var(--warn); border-color:var(--warn); }
  .amount { font-size:30px; font-weight:650; margin:4px 0 0; }
  table { width:100%; border-collapse:collapse; margin:20px 0; font-size:15px; }
  th { text-align:start; font-size:12px; text-transform:uppercase;
       letter-spacing:.04em; color:var(--muted); padding:0 0 8px; font-weight:600; }
  td { padding:10px 0; border-top:1px solid var(--line); vertical-align:top; }
  td.num, th.num { text-align:end; white-space:nowrap; padding-inline-start:10px; }
  tfoot td { border-top:0; padding:4px 0; }
  tfoot tr:first-child td { border-top:2px solid var(--line); padding-top:10px; }
  tfoot .total td { font-weight:650; }
  .pay { border:1px solid var(--line); border-radius:10px; padding:16px; margin-top:8px; }
  .pay h2 { font-size:13px; text-transform:uppercase; letter-spacing:.04em;
            color:var(--muted); margin:0 0 12px; }
  .method { padding:12px 0; border-top:1px solid var(--line); }
  .method:first-of-type { border-top:0; padding-top:0; }
  .method h3 { font-size:15px; margin:0 0 6px; }
  dl { display:grid; grid-template-columns:auto 1fr; gap:4px 14px; margin:0; font-size:14px; }
  dt { color:var(--muted); }
  dd { margin:0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; word-break:break-all; }
  /* The trainer's own words, with the line breaks they typed. */
  .words { margin:12px 0 0; font-size:14px; white-space:pre-line; overflow-wrap:anywhere; }
  .policy { margin-top:20px; }
  .policy h2 { font-size:13px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:0; }
  .policy .words { margin-top:6px; }
  .ref bdi { font-weight:650; }
  .ref { margin-top:14px; padding:12px; border-radius:8px;
         background:color-mix(in srgb, var(--accent) 10%, transparent);
         border:1px solid color-mix(in srgb, var(--accent) 35%, transparent); font-size:14px; }
  footer { margin-top:24px; text-align:center; }
  @media print {
    body { background:#fff; padding:0; }
    .sheet { border:0; max-width:none; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header>
    <div>
      {{with .LogoURL}}<img class="logo" src="{{.}}" alt="">{{end}}
      <h1 dir="auto">{{.BusinessName}}</h1>
      <div class="muted">{{t "Invoice %s" .Number}}{{if .IssueDate}} · {{day .IssueDate}}{{end}}</div>
      <div class="muted">{{say "For %s" .ClientName}}</div>
      {{with .VATNumber}}<div class="muted">{{say "VAT number %s" .}}</div>{{end}}
    </div>
    <div style="text-align:end">
      {{if eq (printf "%s" .Status) "settled"}}
        <span class="status settled">{{t "Paid"}}</span>
      {{else if .IsOverdue}}
        <span class="status overdue">{{t "Overdue"}}</span>
      {{else}}
        <span class="status">{{status .Status}}</span>
      {{end}}
      <p class="amount">{{money .BalanceMinor .Currency}}</p>
      {{if .DueDate}}<div class="muted">{{t "Due %s" (day .DueDate)}}</div>{{end}}
    </div>
  </header>

  <table>
    <thead>
      <tr><th>{{t "Description"}}</th><th class="num">{{t "Qty"}}</th><th class="num">{{t "Unit"}}</th><th class="num">{{t "Amount"}}</th></tr>
    </thead>
    <tbody>
      {{range .Lines}}
      <tr>
        <td dir="auto">{{.Description}}</td>
        <td class="num">{{.Quantity}}</td>
        <td class="num">{{money .UnitPriceMinor $.Currency}}</td>
        <td class="num">{{money .AmountMinor $.Currency}}</td>
      </tr>
      {{end}}
    </tbody>
    <tfoot>
      {{if .VATRateBP}}
      <tr><td colspan="3">{{t "Total before VAT"}}</td><td class="num">{{money .NetMinor .Currency}}</td></tr>
      <tr><td colspan="3">{{t "VAT %s" (rate .VATRateBP)}}</td><td class="num">{{money .VATMinor .Currency}}</td></tr>
      {{end}}
      <tr class="total"><td colspan="3">{{t "Total"}}</td><td class="num">{{money .TotalMinor .Currency}}</td></tr>
      {{if gt .PaidMinor 0}}
      <tr><td colspan="3">{{t "Paid|row"}}</td><td class="num">{{money .PaidMinor .Currency}}</td></tr>
      <tr class="total"><td colspan="3">{{t "Balance"}}</td><td class="num">{{money .BalanceMinor .Currency}}</td></tr>
      {{end}}
    </tfoot>
  </table>

  {{if .VATRateBP}}<p class="muted">{{t "Prices include VAT."}}</p>{{end}}
  {{if .Notes}}<p class="muted" dir="auto">{{.Notes}}</p>{{end}}

  {{if and .Instructions (gt .BalanceMinor 0)}}
  <section class="pay">
    <h2>{{t "How to pay"}}</h2>
    {{range .Instructions.Methods}}
    <div class="method">
      <h3 dir="auto">{{.Label}}</h3>
      <dl>
        {{with .Details.AccountHolder}}<dt>{{t "Account holder"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.BankName}}<dt>{{t "Bank"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.IBAN}}<dt>{{t "IBAN"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.SwiftBIC}}<dt>{{t "SWIFT/BIC"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.AccountNumber}}<dt>{{t "Account"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.RoutingNumber}}<dt>{{t "Routing"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
        {{with .Details.Handle}}<dt>{{t "Send to"}}</dt><dd dir="auto">{{.}}</dd>{{end}}
      </dl>
      {{with .Instructions}}<p class="muted" style="margin:8px 0 0" dir="auto">{{.}}</p>{{end}}
    </div>
    {{end}}
    {{with .Instructions.Note}}<p class="words" dir="auto">{{.}}</p>{{end}}
    {{with .Instructions.Reference}}
    <p class="ref">{{say "Please quote %s as the payment reference." .}}</p>
    {{end}}
  </section>
  {{end}}

  {{if .Instructions}}{{with .Instructions.CancellationPolicy}}
  <section class="policy">
    <h2>{{t "Cancellation policy"}}</h2>
    <p class="words muted" dir="auto">{{.}}</p>
  </section>
  {{end}}{{end}}

  <footer class="muted">{{say "Questions about this invoice? Reply to %s directly." .BusinessName}}</footer>
</main>
</body>
</html>
{{define "closed"}}<!DOCTYPE html>
<html lang="{{lang}}" dir="{{dir}}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>{{t "This link has closed"}}</title>
<style>body { font-family:system-ui,-apple-system,sans-serif; margin:0; padding:48px 24px; text-align:center; color-scheme:light dark; }</style></head>
<body>
<h1>{{t "This link has closed"}}</h1>
<p>{{t "Your trainer may have sent a newer one, or it has expired. Ask them to send it again."}}</p>
</body>
</html>{{end}}`

// renderInvoicePage writes the client-facing invoice page.
func renderInvoicePage(w http.ResponseWriter, r *http.Request, invoice PublicInvoice) {
	invoicePageHeaders(w)
	if err := invoiceTemplate.Execute(w, invoice.lang, "invoice", invoice); err != nil {
		logger.From(r.Context()).ErrorContext(r.Context(), "rendering invoice page failed")
		httpx.Error(w, r, errs.Internal(err, "render invoice"))
	}
}

// renderClosedPage says that a link no longer opens, in the language the
// browser asks for.
func renderClosedPage(w http.ResponseWriter, r *http.Request) {
	invoicePageHeaders(w)
	w.WriteHeader(http.StatusNotFound)
	if err := invoiceTemplate.Execute(w, pagelang.Asked(r.Header.Get("Accept-Language")), "closed", nil); err != nil {
		logger.From(r.Context()).ErrorContext(r.Context(), "rendering the closed invoice page failed")
	}
}

func invoicePageHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// The link is an unguessable secret, so the page must not be cached by a
	// proxy or indexed, and must not leak its own URL through a Referer.
	w.Header().Set("Cache-Control", "no-store, private")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	w.Header().Set("Referrer-Policy", "no-referrer")
	// Browser or app, and which language a closed link speaks.
	w.Header().Set("Vary", "Accept, Accept-Language")
}
