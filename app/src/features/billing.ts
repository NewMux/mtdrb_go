/**
 * Selling a package.
 *
 * The one flow in the app that is deliberately **online-only**.
 *
 * Everything else here queues an operation and converges later, but issuing an
 * invoice takes a gap-free number from a counter the server holds under a row
 * lock. Two devices issuing offline would both mint "2026-014", and in most of
 * the EU a duplicated invoice number is not a bug to reconcile later — it is a
 * tax problem. So this asks the server, and says so plainly when there is no
 * signal.
 *
 * Each step carries an idempotency key, because a retry after a timeout must
 * not sell the client a second pack.
 */

import type { ApiClient } from '@/api/client';
import type { Invoice, ShareLink } from '@/api/types';
import type { Database } from '@/db/types';
import { newId } from '@/lib/id';
import { PAID_MINOR, type InvoiceSummary } from './queries';

export interface PackageSale {
  clientId: string;
  /** What the client sees on the invoice, e.g. "10-session personal training pack". */
  description: string;
  credits: number;
  /** Price of one session, in minor units. */
  unitPriceMinor: number;
  /**
   * The whole pack's price, when it is sold as one — from a price-list
   * offer, say. 3,500.00 for 10 is not 350.00 × 10 once VAT or a discount
   * is involved, and the server carries the part that does not divide onto
   * the pack's last session rather than losing it.
   */
  packPriceMinor?: number;
  currency?: string;
  dueDate?: string | null;
  expiresOn?: string | null;
}

/**
 * Drafts, issues and shares a package invoice.
 *
 * Three calls rather than one because that is the state machine: a draft posts
 * nothing and takes no number, so a mistake is deleted rather than reversed.
 * Issuing is what credits Deferred Revenue and grants the credits.
 *
 * `key` names the sale. A retry of the same sale — the answer to the first try
 * was lost on the way back — must pass the same key, or the client is sold the
 * pack twice; a sale whose terms changed needs a new one. See `saleKeeper`.
 */
export async function sellPackage(
  api: ApiClient,
  sale: PackageSale,
  key: string = newId(),
): Promise<{ invoice: Invoice; share: ShareLink | null }> {
  const draft = await api.post<Invoice>('/v1/invoices', {
    client_id: sale.clientId,
    currency: sale.currency,
    due_date: sale.dueDate ?? null,
    lines: [{
      kind: 'package',
      description: sale.description,
      // `package_credits` is credits *per unit*, and the server grants
      // quantity × package_credits. Ten sessions is therefore ten units of one
      // credit, not ten units of ten — which would grant a hundred and, worse,
      // set the per-credit price to a tenth of the real one, so each delivered
      // session recognised a tenth of the revenue and Deferred Revenue never
      // drained.
      ...(sale.packPriceMinor !== undefined
        ? { quantity: 1, unit_price_minor: sale.packPriceMinor, package_credits: sale.credits }
        : { quantity: sale.credits, unit_price_minor: sale.unitPriceMinor, package_credits: 1 }),
      credits_expire_on: sale.expiresOn ?? null,
    }],
  }, `sale-draft-${key}`);

  const invoice = await api.post<Invoice>(
    `/v1/invoices/${draft.id}/issue`,
    { due_date: sale.dueDate ?? null },
    `sale-issue-${key}`,
  );

  // The link is a convenience, not part of the sale. A failure here leaves a
  // perfectly good issued invoice, so it must not fail the whole flow — the
  // trainer can mint another link from the invoice at any time.
  const share = await shareInvoice(api, invoice.id).catch(() => null);

  return { invoice, share };
}

/** Remembers which key goes with a sale: the same terms again are a retry. */
export function saleKeeper(): (sale: PackageSale) => string {
  let terms = '';
  let key = '';
  return (sale) => {
    const next = JSON.stringify(sale);
    if (next !== terms) { terms = next; key = newId(); }
    return key;
  };
}

/**
 * Mints a link to an invoice. The server keeps only a hash of the token, so a
 * link cannot be shown again, only replaced: the one sent before stops working.
 */
export function shareInvoice(api: ApiClient, id: string): Promise<ShareLink> {
  return api.post<ShareLink>(`/v1/invoices/${id}/share`, {});
}

/** Voids an invoice nothing has been paid or trained against. The number stays used. */
export function voidInvoice(api: ApiClient, id: string, reason: string): Promise<Invoice> {
  return api.post<Invoice>(`/v1/invoices/${id}/void`, { reason: reason.trim() });
}

/** Issues a draft left behind by a sale whose connection dropped halfway. */
export function issueDraft(api: ApiClient, id: string): Promise<Invoice> {
  return api.post<Invoice>(`/v1/invoices/${id}/issue`, {}, `issue-${id}`);
}

/* ───────────────────────── reading the mirror ───────────────────────── */

export type InvoiceFilter = 'open' | 'overdue' | 'paid' | 'void' | 'all';

export interface InvoiceRow extends InvoiceSummary {
  clientId: string;
  issueDate: string | null;
  /** The repeating invoice that made it, if one did. */
  recurringId: string | null;
}

const INVOICE_ROW = `
  SELECT i.id, i.client_id AS clientId, i.number, coalesce(c.full_name, '') AS clientName, i.status,
         coalesce(i.currency, '') AS currency, i.total_minor AS totalMinor, ${PAID_MINOR} AS paidMinor,
         i.issue_date AS issueDate, i.due_date AS dueDate, i.recurring_invoice_id AS recurringId`;

/**
 * Every invoice on the device, newest number first, with whether each is open
 * or overdue left to `inFilter` so one read serves the list and its counts.
 */
export function listInvoices(db: Database): Promise<InvoiceRow[]> {
  return db.select<InvoiceRow>(
    `${INVOICE_ROW} FROM invoices i LEFT JOIN clients c ON c.id = i.client_id
      WHERE i.deleted_at IS NULL
      ORDER BY i.issue_date IS NOT NULL, i.issue_date DESC, i.number DESC, i.id DESC`,
  );
}

/** Issued, and not all of it paid. */
export function isOpen(inv: Pick<InvoiceRow, 'status'>): boolean {
  return inv.status === 'issued' || inv.status === 'partially_paid';
}

export function isOverdue(inv: Pick<InvoiceRow, 'status' | 'dueDate'>, today: string): boolean {
  return isOpen(inv) && inv.dueDate !== null && inv.dueDate < today;
}

export function inFilter(inv: InvoiceRow, filter: InvoiceFilter, today: string): boolean {
  switch (filter) {
    case 'open': return isOpen(inv);
    case 'overdue': return isOverdue(inv, today);
    case 'paid': return inv.status === 'settled';
    case 'void': return inv.status === 'void';
    case 'all': return true;
  }
}

/**
 * An invoice drafted and not issued: a sale whose connection dropped between
 * the two, or a repeating invoice left for the trainer to check. It has no number and nothing is owed, so
 * none of the filters above but "all" holds it; the screens show it on its own
 * until the trainer finishes it or discards it.
 */
export function isUnfinished(inv: Pick<InvoiceRow, 'status'>): boolean {
  return inv.status === 'draft';
}

export interface InvoicePayment {
  id: string;
  amountMinor: number;
  instrument: string;
  receivedOn: string;
  reference: string;
  /** Taken back since: kept in the list, because the books keep it too. */
  reversed: boolean;
}

export interface InvoiceDetail extends InvoiceRow {
  notes: string;
  issuedAt: string | null;
  voidedAt: string | null;
  /**
   * VAT as it was frozen at issue. All null on a draft, on an invoice issued
   * by a practice not registered for it, and on one from before it was kept.
   */
  netMinor: number | null;
  vatMinor: number | null;
  vatRateBp: number | null;
  vatNumber: string | null;
  /** What was sold, as the packs it created. Service lines are the server's to list. */
  packs: { name: string; credits: number; remaining: number; unitPriceMinor: number; expiresAt: string | null }[];
  payments: InvoicePayment[];
  /** Recorded on this device and not yet answered by the server, in minor units. */
  waitingMinor: number;
}

export async function invoiceDetail(db: Database, id: string): Promise<InvoiceDetail | null> {
  const row = await db.selectOne<Omit<InvoiceDetail, 'packs' | 'payments' | 'waitingMinor'>>(
    `${INVOICE_ROW}, coalesce(i.notes, '') AS notes, i.issued_at AS issuedAt, i.voided_at AS voidedAt,
            i.net_minor AS netMinor, i.vat_minor AS vatMinor, i.vat_rate_bp AS vatRateBp, i.vat_number AS vatNumber
       FROM invoices i LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = ? AND i.deleted_at IS NULL`,
    [id],
  );
  if (!row) return null;
  const packs = await db.select<InvoiceDetail['packs'][number]>(
    `SELECT coalesce(name, '') AS name, credits_total AS credits, credits_remaining AS remaining,
            coalesce(unit_price_minor, 0) AS unitPriceMinor, expires_at AS expiresAt
       FROM packages WHERE invoice_id = ? ORDER BY id`, [id],
  );
  const payments = await db.select<Omit<InvoicePayment, 'reversed'> & { reversed: number }>(
    `SELECT id, amount_minor AS amountMinor, coalesce(instrument, '') AS instrument, received_on AS receivedOn,
            coalesce(reference, '') AS reference, reversed_by IS NOT NULL AS reversed
       FROM payments WHERE invoice_id = ? AND reverses_id IS NULL
      ORDER BY received_on DESC, created_at DESC`, [id],
  );
  return {
    ...row, packs, payments: payments.map((p) => ({ ...p, reversed: Boolean(p.reversed) })),
    waitingMinor: (await waitingPayments(db)).get(id) ?? 0,
  };
}

/** Payments still in the outbox, per invoice: recorded, but not yet in the books. */
export async function waitingPayments(db: Database): Promise<Map<string, number>> {
  const rows = await db.select<{ data: string }>(
    `SELECT data FROM outbox WHERE type = 'payment.record' AND status = 'pending'`,
  );
  const out = new Map<string, number>();
  for (const { data } of rows) {
    const p = JSON.parse(data) as { invoice_id: string; amount_minor: number };
    out.set(p.invoice_id, (out.get(p.invoice_id) ?? 0) + p.amount_minor);
  }
  return out;
}
