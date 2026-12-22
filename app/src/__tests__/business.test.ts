/**
 * The money screens' logic: expenses written offline, invoices read from the
 * mirror, reports worked out for the demo, the price list, and receipts.
 */

import { ApiClient, ApiError, NetworkError } from '@/api/client';
import type { InvoiceStatus, PaymentInstrument } from '@/api/types';
import { migrate } from '@/db/migrate';
import { seedDemo } from '@/demo/seed';
import { recordPayment, reversePayment } from '@/features/actions';
import { inFilter, invoiceDetail, isOverdue, listInvoices, saleKeeper, waitingPayments } from '@/features/billing';
import { archiveOffer, chargedMinor, listOffers, saveOffer, sellable } from '@/features/catalog';
import {
  addCategory, attachReceipt, dropRefused, expenseById, expenseCategories, listExpenses, recordExpense, spentByCategory, voidExpense,
} from '@/features/expenses';
import { ImageError, imageType } from '@/features/media';
import { uploadReceipt } from '@/features/receipts';
import { fetchExport, fetchReport, periodAt, quarterOf, reportFromDevice } from '@/features/reports';
import { withBom } from '@/lib/bom';
import { localDay, monthGrid } from '@/lib/day';
import { discard, markFailed, pending } from '@/sync/outbox';
import { MemoryDatabase, memoryTokens, stubFetch } from './support';

let db: MemoryDatabase;
beforeEach(() => { db = new MemoryDatabase(); });
afterEach(() => db.close());

function client(handler: Parameters<typeof stubFetch>[0]) {
  const stub = stubFetch(handler);
  return { api: new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: stub.fetch }), calls: stub.calls };
}

const spend = (amountMinor: number, category = 'expense_equipment', spentOn = '2026-05-10') => recordExpense(db, {
  amountMinor, currency: 'KWD', category, instrument: 'cash' as PaymentInstrument, spentOn, vendor: ' Kit Shop ', notes: '',
});

describe('expenses', () => {
  it('shows at once and queues the whole expense under its own id', async () => {
    const id = await spend(12_500);
    const [op] = await pending(db);
    expect(op).toMatchObject({ type: 'expense.record' });
    expect(op!.data).toEqual({
      id, spent_on: '2026-05-10', amount_minor: 12_500, currency: 'KWD', category: 'expense_equipment',
      instrument: 'cash', vendor: 'Kit Shop', notes: '', receipt_media_id: null,
    });
    expect(await expenseById(db, id)).toMatchObject({ amountMinor: 12_500, vendor: 'Kit Shop', standing: 'waiting', voidedAt: null });
  });

  it('stops counting a voided expense but keeps it in the list', async () => {
    const id = await spend(12_500);
    await spend(3_000, 'expense_other');
    await voidExpense(db, id, 'Entered by mistake');
    expect(await spentByCategory(db, '2026-05-01', '2026-05-31')).toEqual([
      { category: 'expense_other', name: '', isSystem: false, minor: 3_000 },
    ]);
    const row = (await listExpenses(db)).find((e) => e.id === id)!;
    expect(row.voidedAt).not.toBeNull();
    expect(row.voidReason).toBe('Entered by mistake');
    expect((await pending(db)).map((o) => o.type)).toEqual(['expense.record', 'expense.record', 'expense.void']);
    // Voiding again keeps the first time and reason, as the server does.
    await voidExpense(db, id, 'again');
    expect((await expenseById(db, id))!.voidReason).toBe('Entered by mistake');
  });

  it('does not count an expense the server refused, and forgets it when discarded', async () => {
    const id = await spend(12_500);
    const [op] = await pending(db);
    await markFailed(db, op!.id, 'rejected', 'validation_failed', 'no such category');
    expect((await expenseById(db, id))!.standing).toBe('refused');
    expect(await spentByCategory(db, '2026-05-01', '2026-05-31')).toEqual([]);

    await discard(db, op!.id);
    await dropRefused(db, op!);
    expect(await expenseById(db, id)).toBeNull();
  });

  it('brings an expense back when voiding it was refused', async () => {
    const id = await spend(12_500);
    await voidExpense(db, id);
    const op = (await pending(db))[1]!;
    await dropRefused(db, op);
    expect((await expenseById(db, id))!.voidedAt).toBeNull();
  });

  it('offers the most used categories first and the catch-all last', async () => {
    for (const [slug, name, system] of [
      ['expense_equipment', 'Equipment', 1], ['expense_floor_rent', 'Floor Rent', 1], ['expense_other', 'Other', 1], ['expense_x', 'Music', 0],
    ] as const) {
      await db.execute('INSERT INTO expense_categories (id, slug, name, is_system) VALUES (?, ?, ?, ?)', [slug, slug, name, system]);
    }
    await spend(100, 'expense_x');
    expect((await expenseCategories(db)).map((c) => c.slug)).toEqual(['expense_x', 'expense_equipment', 'expense_floor_rent', 'expense_other']);
  });

  it('adds a category through the server and uses the slug it gives', async () => {
    const { api, calls } = client(() => ({ status: 201, body: { id: 'c1', slug: 'expense_c1', name: 'Music' } }));
    expect(await addCategory(db, api, ' Music ')).toBe('expense_c1');
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({ name: 'Music' });
    expect(await expenseCategories(db)).toEqual([{ slug: 'expense_c1', name: 'Music', isSystem: false }]);
  });
});

describe('receipts', () => {
  const photo = { uri: 'file:///cache/receipt.jpg', mimeType: 'image/jpeg' };

  it('puts the photograph straight into storage, then confirms it', async () => {
    const { api, calls } = client((url) => url.endsWith('/uploads')
      ? { status: 201, body: { object: { id: 'm1' }, upload_url: 'https://store.test/put', headers: { 'Content-Type': 'image/jpeg' } } }
      : { status: 200, body: { id: 'm1' } });
    const direct: { url: string; init?: RequestInit }[] = [];
    const raw = (async (url: string, init?: RequestInit) => {
      direct.push({ url, init });
      return { ok: true, blob: async () => new Blob(['photo']) } as Response;
    }) as unknown as typeof fetch;

    expect(await uploadReceipt(api, photo, raw)).toBe('m1');
    expect(calls.map((c) => c.url)).toEqual(['https://api.test/v1/media/uploads', 'https://api.test/v1/media/m1/confirm']);
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ kind: 'receipt', content_type: 'image/jpeg', byte_size: 5 });
    expect(direct[1]).toMatchObject({ url: 'https://store.test/put', init: { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' } } });

    await db.execute(`INSERT INTO expenses (id, spent_on, amount_minor, category) VALUES ('e1', '2026-05-01', 100, 'expense_other')`);
    await attachReceipt(db, api, 'e1', 'm1');
    expect(calls[2]).toMatchObject({ url: 'https://api.test/v1/expenses/e1/receipt', init: { method: 'PUT' } });
    expect((await expenseById(db, 'e1'))!.receiptMediaId).toBe('m1');
  });

  it('does not confirm bytes that never arrived', async () => {
    const { api, calls } = client(() => ({ status: 201, body: { object: { id: 'm1' }, upload_url: 'https://store.test/put', headers: {} } }));
    const refusing = (async (url: string) => ({ ok: !url.startsWith('https'), blob: async () => new Blob(['photo']) } as Response)) as unknown as typeof fetch;
    await expect(uploadReceipt(api, photo, refusing)).rejects.toMatchObject({ problem: 'upload' });
    const dropping = (async (url: string) => {
      if (url.startsWith('https')) throw new TypeError('Network request failed');
      return { ok: true, blob: async () => new Blob(['photo']) } as Response;
    }) as unknown as typeof fetch;
    await expect(uploadReceipt(api, photo, dropping)).rejects.toBeInstanceOf(NetworkError);
    expect(calls.some((c) => c.url.endsWith('/confirm'))).toBe(false);
  });

  it('knows an image by its type or its name, and refuses the rest', async () => {
    expect(imageType({ uri: 'x', mimeType: 'image/jpg' })).toBe('image/jpeg');
    expect(imageType({ uri: 'ph://IMG_1.HEIC' })).toBe('image/heic');
    expect(imageType({ uri: 'a.gif', mimeType: 'image/gif' })).toBeNull();
    const { api } = client(() => ({ status: 200, body: {} }));
    await expect(uploadReceipt(api, { uri: 'a.gif' })).rejects.toBeInstanceOf(ImageError);
  });
});

async function seedInvoice(id: string, status: InvoiceStatus, dueDate: string | null, total = 50_000) {
  await db.execute(
    `INSERT INTO invoices (id, client_id, number, status, currency, total_minor, issue_date, due_date) VALUES (?, 'c1', ?, ?, 'EUR', ?, '2026-05-01', ?)`,
    [id, `N-${id}`, status, total, dueDate],
  );
}

describe('invoices on the device', () => {
  beforeEach(async () => {
    await db.execute(`INSERT INTO clients (id, full_name) VALUES ('c1', 'Dana')`);
    await seedInvoice('a', 'issued', '2026-05-09');
    await seedInvoice('b', 'partially_paid', '2026-05-10');
    await seedInvoice('c', 'settled', '2026-05-01');
    await seedInvoice('d', 'void', '2026-05-01');
  });

  it('sorts them into what is owed, late, paid and void', async () => {
    const rows = await listInvoices(db);
    const ids = (f: Parameters<typeof inFilter>[1]) => rows.filter((r) => inFilter(r, f, '2026-05-10')).map((r) => r.id).sort();
    expect(ids('open')).toEqual(['a', 'b']);
    // Due today is not late yet, and a paid or void invoice never is.
    expect(ids('overdue')).toEqual(['a']);
    expect(ids('paid')).toEqual(['c']);
    expect(ids('void')).toEqual(['d']);
    expect(ids('all')).toHaveLength(4);
    expect(isOverdue({ status: 'issued', dueDate: null }, '2026-05-10')).toBe(false);
  });

  it('never calls an invoice paid because of a payment still waiting', async () => {
    await recordPayment(db, 'a', 50_000, 'cash', { currency: 'EUR' });
    const inv = (await invoiceDetail(db, 'a'))!;
    expect(inv).toMatchObject({ status: 'issued', paidMinor: 0, waitingMinor: 50_000, payments: [] });
    expect((await waitingPayments(db)).get('b')).toBeUndefined();
  });

  it('shows VAT as it was frozen, and none where none was kept', async () => {
    await db.execute(`UPDATE invoices SET net_minor = 47619, vat_minor = 2381, vat_rate_bp = 500, vat_number = '100123456700003' WHERE id = 'a'`);
    expect(await invoiceDetail(db, 'a')).toMatchObject({ netMinor: 47_619, vatMinor: 2_381, vatRateBp: 500, vatNumber: '100123456700003' });
    expect(await invoiceDetail(db, 'b')).toMatchObject({ netMinor: null, vatMinor: null, vatRateBp: null, vatNumber: null, recurringId: null });
  });

  it('keeps a payment taken back in the list, marked, and owes the money again', async () => {
    await db.execute(
      `INSERT INTO payments (id, invoice_id, amount_minor, currency, instrument, received_on) VALUES ('p1', 'b', 20000, 'EUR', 'cash', '2026-05-02')`,
    );
    expect((await invoiceDetail(db, 'b'))!.paidMinor).toBe(20_000);
    await reversePayment(db, 'p1');
    const inv = (await invoiceDetail(db, 'b'))!;
    expect(inv.paidMinor).toBe(0);
    expect(inv.payments).toMatchObject([{ id: 'p1', reversed: true }]);
  });

  it('gives a retried sale the same key and a changed one a new key', () => {
    const keyFor = saleKeeper();
    const sale = { clientId: 'c1', description: 'Ten', credits: 10, unitPriceMinor: 5_000 };
    const first = keyFor(sale);
    expect(keyFor({ ...sale })).toBe(first);
    expect(keyFor({ ...sale, credits: 20 })).not.toBe(first);
  });
});

describe('the price list', () => {
  const terms = { name: ' Ten ', kind: 'session_pack' as const, credits: 10, priceMinor: 35_000, validityDays: null, sessionTypeId: null };
  const saved = {
    id: 'o1', name: 'Ten', description: '', kind: 'session_pack', credits: 10, price_minor: 35_000, currency: 'KWD',
    price_includes_vat: true, validity_days: null, cycle: 'one_off', session_type_id: null, sort_order: 0, archived_at: null,
  };

  it('saves through the server and shows its answer before the next sync', async () => {
    const { api, calls } = client((url) => ({ status: 200, body: url.endsWith('/archive') ? { ...saved, archived_at: '2026-05-01T00:00:00Z' } : saved }));
    await saveOffer(db, api, terms);
    expect(await listOffers(db)).toMatchObject([{ id: 'o1', name: 'Ten', credits: 10, currency: 'KWD' }]);
    // Clearing a term is said outright, or the server would leave it as it was.
    await saveOffer(db, api, { ...terms, id: 'o1' });
    expect(calls[1]!.init!.method).toBe('PATCH');
    expect(JSON.parse(String(calls[1]!.init!.body))).toMatchObject({ clear_validity: true, clear_session_type: true });
    await archiveOffer(db, api, 'o1', true);
    expect(await listOffers(db)).toEqual([]);
    expect(await listOffers(db, true)).toHaveLength(1);
  });

  it('adds the tax to a price quoted without it, for a practice that charges it', () => {
    const registered = { vatRegistered: true, vatRateBp: 1_000 };
    expect(chargedMinor({ priceMinor: 35_005, priceIncludesVat: false }, registered)).toBe(38_506);
    expect(chargedMinor({ priceMinor: 35_005, priceIncludesVat: true }, registered)).toBe(35_005);
    expect(chargedMinor({ priceMinor: 35_005, priceIncludesVat: false }, { vatRegistered: false, vatRateBp: 1_000 })).toBe(35_005);
    expect(chargedMinor({ priceMinor: 35_005, priceIncludesVat: false }, null)).toBe(35_005);
  });

  it('works on the device alone in the demo, and sells only packs of sessions', async () => {
    await db.execute(`INSERT INTO settings (id, currency) VALUES ('t', 'KWD')`);
    await saveOffer(db, null, { ...terms, validityDays: 90 });
    await db.execute(`INSERT INTO package_offers (id, name, kind, credits, price_minor) VALUES ('m', 'Monthly', 'monthly_coaching', NULL, 100)`);
    const list = await listOffers(db);
    expect(list).toHaveLength(2);
    expect(sellable(list)).toMatchObject([{ name: 'Ten', validityDays: 90, currency: 'KWD' }]);
  });
});

describe('reports', () => {
  it('steps through months, quarters and years, ending the current one today', () => {
    const now = new Date(2026, 1, 14);
    expect(periodAt('month', 0, now)).toEqual({ from: '2026-02-01', to: '2026-02-14', current: true });
    expect(periodAt('month', -2, now)).toEqual({ from: '2025-12-01', to: '2025-12-31', current: false });
    expect(periodAt('quarter', -1, now)).toEqual({ from: '2025-10-01', to: '2025-12-31', current: false });
    expect(quarterOf(periodAt('quarter', -1, now))).toBe(4);
    expect(periodAt('year', -1, now)).toMatchObject({ from: '2025-01-01', to: '2025-12-31' });
  });

  it('reads the server\'s five reports into one', async () => {
    const { api } = client((url) => {
      if (url.includes('profit-and-loss')) {
        return { status: 200, body: {
          currency: 'KWD', gross_revenue_minor: 90_000, operating_expenses_minor: 40_000, net_profit_minor: 50_000,
          revenue: [{ slug: 'training_revenue', name: 'Training Revenue', balance_minor: 90_000 }, { slug: 'late_cancellation_revenue', balance_minor: 0 }],
          expenses: [{ slug: 'expense_other', name: 'Other', balance_minor: 40_000 }],
        } };
      }
      if (url.includes('/cash')) return { status: 200, body: { total_minor: 10_000, by_instrument: [{ instrument: 'cash', amount_minor: 10_000 }] } };
      if (url.includes('/overview')) return { status: 200, body: { months: [{ month: '2026-05-01', earned_minor: 90_000, unearned_minor: 7_000 }] } };
      if (url.includes('/receivables')) {
        return { status: 200, body: { total_minor: 5_000, overdue_minor: 2_000, not_yet_due_minor: 3_000, buckets: [{ from_days: 61, amount_minor: 2_000, invoice_count: 1 }] } };
      }
      return { status: 200, body: { balanced: true, total_debits_minor: 1, total_credits_minor: 1 } };
    });
    const r = await fetchReport(api, { from: '2026-05-01', to: '2026-05-10', current: true });
    expect(r.profit.revenue).toEqual([{ slug: 'training_revenue', name: 'Training Revenue', minor: 90_000 }]);
    expect(r).toMatchObject({ unearnedMinor: 7_000, trial: { balanced: true }, owed: { buckets: [{ fromDays: 61, toDays: null, minor: 2_000 }] } });
  });

  it('downloads a file as text, and says why when it is refused', async () => {
    const calls: string[] = [];
    const api = new ApiClient({
      baseUrl: 'https://api.test', tokens: memoryTokens(),
      fetchImpl: (async (url: string) => {
        calls.push(url);
        return calls.length === 1
          ? { ok: true, status: 200, text: async () => 'Number,Client\r\n1,نورة\r\n' }
          : { ok: false, status: 400, text: async () => '{"error":{"code":"validation_failed","message":"no"}}' };
      }) as unknown as typeof fetch,
    });
    const period = { from: '2026-05-01', to: '2026-05-31', current: false };
    const file = await fetchExport(api, 'invoices', period);
    expect(calls[0]).toBe('https://api.test/v1/exports/invoices.csv?from=2026-05-01&to=2026-05-31');
    expect(file).toEqual({ name: 'coachpulse-invoices-2026-05-01-to-2026-05-31.csv', text: 'Number,Client\r\n1,نورة\r\n' });
    await expect(fetchExport(api, 'journal', period)).rejects.toBeInstanceOf(ApiError);
  });

  it('puts back the mark a spreadsheet needs, once', () => {
    expect(withBom('a')).toBe('\uFEFFa');
    expect(withBom('\uFEFFa')).toBe('\uFEFFa');
  });
});

describe('the demo\'s business', () => {
  it('works its reports out from its own rows', async () => {
    const demo = new MemoryDatabase({ baseOnly: true });
    await migrate(demo);
    await seedDemo(demo);
    const report = await reportFromDevice(demo, periodAt('month', 0));

    expect(report.months).toHaveLength(6);
    expect(report.profit.profitMinor).toBe(report.profit.earnedMinor - report.profit.spentMinor);
    expect(report.months.at(-1)).toMatchObject({ earnedMinor: report.profit.earnedMinor, spentMinor: report.profit.spentMinor });
    // The rent entered twice was voided, so it counts once.
    expect(report.profit.expenses.find((e) => e.slug === 'expense_floor_rent')?.minor).toBe(35_000);
    // Every session used is one a pack has paid for.
    const books = await demo.selectOne<{ used: number; gone: number }>(
      `SELECT (SELECT sum(-delta) FROM credit_transactions WHERE reason != 'purchase') AS used,
              (SELECT sum(credits_total - credits_remaining) FROM packages) AS gone`,
    );
    expect(books!.used).toBe(books!.gone);
    expect(report.owed.totalMinor).toBeGreaterThan(0);
    expect(report.trial).toBeNull();

    // A void invoice, one offer off the list, and nothing dated ahead.
    expect((await listInvoices(demo)).filter((i) => i.status === 'void')).toHaveLength(1);
    expect((await listOffers(demo, true)).filter((o) => o.archived)).toHaveLength(1);
    expect((await listExpenses(demo)).every((e) => e.spentOn <= localDay())).toBe(true);

    const before = (await listExpenses(demo)).length;
    await seedDemo(demo);
    expect(await listExpenses(demo)).toHaveLength(before);
    demo.close();
  });
});

describe('a month to pick a day from', () => {
  it('starts the week where the practice does', () => {
    // 1 May 2026 is a Friday.
    expect(monthGrid(2026, 4, 1)[0]).toEqual([null, null, null, null, '2026-05-01', '2026-05-02', '2026-05-03']);
    expect(monthGrid(2026, 4, 6)[0]![6]).toBe('2026-05-01');
    expect(monthGrid(2026, 1, 1).flat().filter(Boolean)).toHaveLength(28);
  });
});
