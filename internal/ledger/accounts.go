// Package ledger implements CoachPulse's double-entry accounting.
//
// Three rules hold throughout, and the rest of the package exists to keep them
// true:
//
//  1. Every journal entry balances. The database asserts this at commit, so a
//     bug here produces a failed transaction rather than a corrupt ledger.
//  2. Entries are immutable. A correction is a reversing entry, never an edit.
//  3. Revenue is recognized when a session is delivered, not when money
//     arrives. Prepaid packs sit in Deferred Revenue — a liability — until the
//     training they paid for actually happens.
//
// Nothing outside this package writes to journal_entries or journal_lines.
// Domain packages describe what happened and call Post.
package ledger

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/NewMux/mtdrb_go/internal/db"
	"github.com/NewMux/mtdrb_go/internal/platform/errs"
	"github.com/NewMux/mtdrb_go/internal/platform/ids"
)

// AccountType classifies an account for reporting.
type AccountType string

const (
	TypeAsset     AccountType = "asset"
	TypeLiability AccountType = "liability"
	TypeEquity    AccountType = "equity"
	TypeRevenue   AccountType = "revenue"
	TypeExpense   AccountType = "expense"
)

// NormalBalance is the side on which an account increases.
type NormalBalance string

const (
	// DebitNormal accounts — assets and expenses — increase on the debit side.
	DebitNormal NormalBalance = "debit"
	// CreditNormal accounts — liabilities, equity and revenue — increase on
	// the credit side.
	CreditNormal NormalBalance = "credit"
)

// Slug identifies a system account independently of its display name, which a
// trainer may rename or localise. Posting rules reference accounts by slug.
type Slug string

const (
	SlugCashOnHand         Slug = "cash_on_hand"
	SlugBank               Slug = "bank"
	SlugDigitalWallet      Slug = "digital_wallet"
	SlugAccountsReceivable Slug = "accounts_receivable"
	// SlugDeferredRevenue holds training that has been paid for but not yet
	// delivered. It is the account that makes prepaid packs honest.
	SlugDeferredRevenue Slug = "deferred_revenue"
	// SlugVATPayable holds VAT charged to clients until it is paid on. It is a
	// liability, so it never reaches revenue or profit.
	SlugVATPayable        Slug = "vat_payable"
	SlugOwnersEquity      Slug = "owners_equity"
	SlugTrainingRevenue   Slug = "training_revenue"
	SlugLateCancelRevenue Slug = "late_cancellation_revenue"

	// Expense accounts, one per category a new practice starts with. A trainer
	// adds their own beside them (CreateExpenseAccount).
	SlugExpenseRent          Slug = "expense_floor_rent"
	SlugExpenseEquipment     Slug = "expense_equipment"
	SlugExpenseCertification Slug = "expense_certifications"
	SlugExpenseSupplements   Slug = "expense_supplement_inventory"
	SlugExpenseTravel        Slug = "expense_travel_mileage"
	SlugExpenseInsurance     Slug = "expense_insurance"
	SlugExpenseOther         Slug = "expense_other"
)

// Account is one line of the chart of accounts.
type Account struct {
	ID            ids.ID        `json:"id"`
	Code          string        `json:"code"`
	Name          string        `json:"name"`
	Type          AccountType   `json:"type"`
	NormalBalance NormalBalance `json:"normal_balance"`
	IsSystem      bool          `json:"is_system"`
	Slug          Slug          `json:"slug,omitempty"`
}

// systemAccount describes a seeded account.
type systemAccount struct {
	Code string
	Name string
	Type AccountType
	Slug Slug
}

// systemChart is the opening chart of accounts every tenant receives.
//
// Codes follow the conventional ranges — 1xxx assets, 2xxx liabilities,
// 3xxx equity, 4xxx revenue, 5xxx expenses — so an accountant handed the tax
// export recognises the shape immediately.
var systemChart = []systemAccount{
	{"1000", "Cash on Hand", TypeAsset, SlugCashOnHand},
	{"1010", "Bank Account", TypeAsset, SlugBank},
	{"1020", "Digital Wallet", TypeAsset, SlugDigitalWallet},
	{"1100", "Accounts Receivable", TypeAsset, SlugAccountsReceivable},

	{"2100", "Deferred Revenue — Unearned Session Credits", TypeLiability, SlugDeferredRevenue},

	{"3000", "Owner's Equity", TypeEquity, SlugOwnersEquity},

	{"4000", "Training Revenue", TypeRevenue, SlugTrainingRevenue},
	{"4100", "Late Cancellation Revenue", TypeRevenue, SlugLateCancelRevenue},

	{"5000", "Floor Rent", TypeExpense, SlugExpenseRent},
	{"5100", "Equipment", TypeExpense, SlugExpenseEquipment},
	{"5200", "Certifications", TypeExpense, SlugExpenseCertification},
	{"5300", "Supplement Inventory", TypeExpense, SlugExpenseSupplements},
	{"5400", "Travel and Mileage", TypeExpense, SlugExpenseTravel},
	{"5500", "Insurance", TypeExpense, SlugExpenseInsurance},
	{"5900", "Other Operating Expenses", TypeExpense, SlugExpenseOther},
}

// EnsureVATAccount gives a practice the account its VAT is held in.
//
// It is opened the first time VAT is charged rather than seeded with the
// rest: most practices are not registered, and an account they never use has
// no place in their books. Calling it again does nothing.
func (s *Service) EnsureVATAccount(ctx context.Context, tx pgx.Tx, tenantID ids.ID) error {
	if _, err := tx.Exec(ctx, `
		INSERT INTO accounts (id, tenant_id, code, name, type, normal_balance, is_system, slug)
		VALUES ($1, $2, '2200', 'VAT Payable', 'liability', 'credit', true, $3)
		ON CONFLICT (tenant_id, slug) WHERE slug IS NOT NULL DO NOTHING`,
		ids.New(), tenantID, string(SlugVATPayable)); err != nil {
		return errs.Internal(err, "open the VAT account")
	}
	return nil
}

// NormalBalanceFor returns the side on which the given account type increases.
func NormalBalanceFor(t AccountType) NormalBalance {
	switch t {
	case TypeAsset, TypeExpense:
		return DebitNormal
	default:
		return CreditNormal
	}
}

// SeedChartOfAccounts installs the opening chart for a new tenant.
//
// It runs inside the signup transaction: a tenant without accounts cannot post
// anything, so a half-provisioned account must not be reachable.
func (s *Service) SeedChartOfAccounts(ctx context.Context, tx pgx.Tx, tenantID ids.ID, currency string) error {
	// Inserted as one set-based statement rather than COPY: Postgres refuses
	// COPY FROM on a table with row-level security, and the app role is
	// deliberately not exempt from it (ADR 0002).
	n := len(systemChart)
	accountIDs := make([]ids.ID, n)
	codes := make([]string, n)
	names := make([]string, n)
	types := make([]string, n)
	normals := make([]string, n)
	slugs := make([]string, n)

	for i, a := range systemChart {
		accountIDs[i] = ids.New()
		codes[i] = a.Code
		names[i] = a.Name
		types[i] = string(a.Type)
		normals[i] = string(NormalBalanceFor(a.Type))
		slugs[i] = string(a.Slug)
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO accounts (id, tenant_id, code, name, type, normal_balance, is_system, slug)
		SELECT a.id, $1, a.code, a.name, a.type::account_type,
		       a.normal_balance::normal_balance, true, a.slug
		  FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
		    AS a(id, code, name, type, normal_balance, slug)`,
		tenantID, accountIDs, codes, names, types, normals, slugs,
	); err != nil {
		return errs.Internal(err, "seed chart of accounts")
	}
	return nil
}

// resolveSlugs loads the account ids for the given slugs in one query.
//
// Posting rules name accounts by slug; this is the single place that turns
// those names into ids, so a missing system account fails loudly at the point
// of posting rather than producing a silently misfiled entry.
func resolveSlugs(ctx context.Context, tx pgx.Tx, slugs []Slug) (map[Slug]ids.ID, error) {
	if len(slugs) == 0 {
		return map[Slug]ids.ID{}, nil
	}
	wanted := make([]string, 0, len(slugs))
	for _, s := range slugs {
		wanted = append(wanted, string(s))
	}

	rows, err := tx.Query(ctx,
		`SELECT slug, id FROM accounts WHERE slug = ANY($1) AND archived_at IS NULL`, wanted)
	if err != nil {
		return nil, errs.Internal(err, "resolve accounts")
	}
	defer rows.Close()

	out := make(map[Slug]ids.ID, len(slugs))
	for rows.Next() {
		var slug string
		var id ids.ID
		if err := rows.Scan(&slug, &id); err != nil {
			return nil, errs.Internal(err, "scan account")
		}
		out[Slug(slug)] = id
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read accounts")
	}

	for _, s := range slugs {
		if _, ok := out[s]; !ok {
			return nil, errs.Internal(nil, "system account %q is missing from this tenant's chart of accounts", s)
		}
	}
	return out, nil
}

// ListAccounts returns the tenant's chart of accounts in code order.
func (s *Service) ListAccounts(ctx context.Context, tx pgx.Tx) ([]Account, error) {
	rows, err := tx.Query(ctx,
		`SELECT id, code, name, type::text, normal_balance::text, is_system, coalesce(slug, '')
		   FROM accounts WHERE archived_at IS NULL ORDER BY code`)
	if err != nil {
		return nil, errs.Internal(err, "list accounts")
	}
	defer rows.Close()

	var out []Account
	for rows.Next() {
		var a Account
		var typ, nb, slug string
		if err := rows.Scan(&a.ID, &a.Code, &a.Name, &typ, &nb, &a.IsSystem, &slug); err != nil {
			return nil, errs.Internal(err, "scan account")
		}
		a.Type, a.NormalBalance, a.Slug = AccountType(typ), NormalBalance(nb), Slug(slug)
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read accounts")
	}
	return out, nil
}

// ExpenseAccount is an expense account as a trainer meets it: a category.
type ExpenseAccount struct {
	ID       ids.ID `json:"id"`
	Slug     Slug   `json:"slug"`
	Code     string `json:"code"`
	Name     string `json:"name"`
	IsSystem bool   `json:"is_system"`
	// ArchivedAt is always nil in lists; it travels so a device can hide one.
	ArchivedAt *time.Time `json:"archived_at"`
	ServerSeq  int64      `json:"server_seq"`
}

const expenseAccountColumns = `id, slug, code, name, is_system, archived_at, server_seq`

func scanExpenseAccount(row pgx.Row) (ExpenseAccount, error) {
	var a ExpenseAccount
	var slug string
	err := row.Scan(&a.ID, &slug, &a.Code, &a.Name, &a.IsSystem, &a.ArchivedAt, &a.ServerSeq)
	a.Slug = Slug(slug)
	return a, err
}

// ExpenseAccounts lists the categories an expense can be filed under.
func (s *Service) ExpenseAccounts(ctx context.Context, tx pgx.Tx) ([]ExpenseAccount, error) {
	rows, err := tx.Query(ctx, `SELECT `+expenseAccountColumns+`
		  FROM accounts
		 WHERE type = 'expense' AND slug IS NOT NULL AND archived_at IS NULL
		 ORDER BY code`)
	if err != nil {
		return nil, errs.Internal(err, "list expense accounts")
	}
	defer rows.Close()

	out := []ExpenseAccount{}
	for rows.Next() {
		a, err := scanExpenseAccount(rows)
		if err != nil {
			return nil, errs.Internal(err, "scan expense account")
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.Internal(err, "read expense accounts")
	}
	return out, nil
}

// customExpenseCodes is where a trainer's own categories are numbered: after
// the seeded ones and before 5900 Other, so "Other" stays last in every list.
const firstCustomExpenseCode, lastCustomExpenseCode = 5600, 5899

// CreateExpenseAccount adds a category of the trainer's own.
//
// It is an ordinary 5xxx account, so everything that reads the chart (the
// profit and loss, the trial balance, the journal export) has it without
// being told. Creating the same id again answers with the first.
func (s *Service) CreateExpenseAccount(ctx context.Context, tx pgx.Tx, tenantID ids.ID, id *ids.ID, name string) (ExpenseAccount, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return ExpenseAccount{}, errs.Invalid(errs.CodeValidation, "a category needs a name").
			WithField("name", "is required")
	}
	if utf8.RuneCountInString(name) > 60 {
		return ExpenseAccount{}, errs.Invalid(errs.CodeValidation, "that category name is too long").
			WithField("name", "must be 60 characters or fewer")
	}

	// Two devices adding a category at once take turns, so they cannot both
	// be handed the same code.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE`, tenantID); err != nil {
		return ExpenseAccount{}, errs.Internal(err, "lock practice")
	}

	accountID := db.ResolveID(id)
	existing, err := scanExpenseAccount(tx.QueryRow(ctx,
		`SELECT `+expenseAccountColumns+` FROM accounts WHERE id = $1 AND type = 'expense'`, accountID))
	if err == nil {
		return existing, nil
	}
	if !db.IsNoRows(err) {
		return ExpenseAccount{}, errs.Internal(err, "look up category")
	}

	var code *int
	if err := tx.QueryRow(ctx, `
		SELECT min(n) FROM generate_series($1::int, $2::int) n
		 WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE code = n::text)`,
		firstCustomExpenseCode, lastCustomExpenseCode).Scan(&code); err != nil {
		return ExpenseAccount{}, errs.Internal(err, "choose an account code")
	}
	if code == nil {
		return ExpenseAccount{}, errs.Conflict(errs.CodeValidation, "this practice has no room for another category")
	}

	created, err := scanExpenseAccount(tx.QueryRow(ctx, `
		INSERT INTO accounts (id, tenant_id, code, name, type, normal_balance, is_system, slug)
		VALUES ($1, $2, $3, $4, 'expense', 'debit', false, $5)
		RETURNING `+expenseAccountColumns,
		accountID, tenantID, fmt.Sprintf("%d", *code), name,
		"expense_"+strings.ReplaceAll(accountID.String(), "-", "")))
	if err != nil {
		switch {
		case db.IsUniqueViolation(err, "accounts_expense_name_key"):
			return ExpenseAccount{}, errs.Conflict("category_exists", "you already have a category called %q", name)
		case db.IsUniqueViolation(err, "accounts_pkey"):
			return ExpenseAccount{}, db.ErrIDTakenElsewhere("category")
		}
		return ExpenseAccount{}, errs.Internal(err, "create category")
	}
	return created, nil
}

// IsExpenseAccount reports whether a slug names a category still in use.
func (s *Service) IsExpenseAccount(ctx context.Context, tx pgx.Tx, slug Slug) (bool, error) {
	var ok bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM accounts
		                WHERE slug = $1 AND type = 'expense' AND archived_at IS NULL)`,
		string(slug)).Scan(&ok); err != nil {
		return false, errs.Internal(err, "look up category")
	}
	return ok, nil
}
