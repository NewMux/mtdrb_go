/**
 * Invoices that repeat, as this device arranges them. The dates are the ones
 * internal/billing/recurring_test.go checks: change both together, or the
 * phone will promise a day the server does not bill.
 */

import { forgetClient } from '@/db/forget';
import { pendingResync } from '@/db/migrate';
import {
  billedFrom, comingDates, deleteRecurring, dropRefusedRecurring, listRecurring, nextFrom, pauseRecurring, recurringById, saveRecurring,
  type Cadence, type RecurringTerms,
} from '@/features/recurring';
import * as outbox from '@/sync/outbox';
import { MemoryDatabase } from './support';

const TODAY = '2026-12-16';
let db: MemoryDatabase;
beforeEach(async () => {
  db = new MemoryDatabase();
  await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES ('c1','Dana Rivers','active',''), ('c2','Morgan Hale','active','')`);
});
afterEach(() => { db.close(); });

const terms = (over: Partial<RecurringTerms> = {}): RecurringTerms => ({
  clientId: 'c1', currency: 'EUR', notes: ' Thanks ', cadence: 'monthly', every: 1, startsOn: '2027-01-31', endsOn: null,
  lines: [{ kind: 'service', description: 'Coaching', quantity: 1, unit_price_minor: 18_000 }],
  autoIssue: true, dueDays: 14, paymentMethodId: null, ...over,
});
const sent = async () => (await outbox.pending(db)).map((o) => ({ type: o.type, data: o.data }));

describe('the dates', () => {
  it.each<[string, Cadence, number, string | null, string, string | null]>([
    ['2026-03-10', 'monthly', 1, null, '2026-03-01', '2026-03-10'],
    ['2026-01-10', 'monthly', 1, null, '2026-03-10', '2026-03-10'],
    ['2026-01-31', 'monthly', 1, null, '2026-02-01', '2026-02-28'],
    ['2026-01-31', 'monthly', 1, null, '2026-03-01', '2026-03-31'],
    ['2027-12-31', 'monthly', 2, null, '2028-01-01', '2028-02-29'],
    ['2026-01-15', 'monthly', 3, null, '2026-04-16', '2026-07-15'],
    ['2026-03-02', 'weekly', 2, null, '2026-03-03', '2026-03-16'],
    ['2016-02-29', 'weekly', 1, null, '2026-03-04', '2026-03-09'],
    ['2026-03-01', 'monthly', 1, '2026-04-01', '2026-03-02', '2026-04-01'],
    ['2026-03-01', 'monthly', 1, '2026-04-01', '2026-04-02', null],
  ])('from %s, %s every %i, ending %s, on or after %s is %s', (startsOn, cadence, every, endsOn, day, want) => {
    expect(nextFrom({ startsOn, cadence, every, endsOn }, day)).toBe(want);
  });

  it('lists the ones to come, and stops at the end', () => {
    expect(comingDates({ startsOn: '2026-12-31', cadence: 'monthly', every: 1, endsOn: '2027-02-28' }, TODAY, 5))
      .toEqual(['2026-12-31', '2027-01-31', '2027-02-28']);
  });

  it('bills a start of a few days ago, and not a year at once', () => {
    expect(billedFrom(terms({ startsOn: '2026-12-09' }), null, TODAY)).toBe('2026-12-09');
    expect(billedFrom(terms({ startsOn: '2025-12-20' }), null, TODAY)).toBe(TODAY);
  });
});

describe('arranging one', () => {
  it('is here at once and sent whole, with the id it was given', async () => {
    const id = await saveRecurring(db, terms(), undefined, TODAY);
    expect(await recurringById(db, id)).toMatchObject({
      clientName: 'Dana Rivers', totalMinor: 18_000, nextRunOn: '2027-01-31', autoIssue: true, paused: false, notes: 'Thanks', problem: null,
    });
    expect(await sent()).toEqual([{ type: 'recurring_invoice.save', data: {
      id, client_id: 'c1', notes: 'Thanks', cadence: 'monthly', every: 1, starts_on: '2027-01-31', ends_on: null,
      lines: [{ kind: 'service', description: 'Coaching', quantity: 1, unit_price_minor: 18_000 }],
      auto_issue: true, due_days: 14, payment_method_id: null,
    } }]);
  });

  it('never bills again a day it has made, and keeps one that is owed', async () => {
    const id = await saveRecurring(db, terms({ startsOn: TODAY }), undefined, TODAY);
    expect((await recurringById(db, id))?.nextRunOn).toBe(TODAY);
    await db.execute(`UPDATE recurring_invoices SET last_run_on = ?, next_run_on = '2027-01-16'`, [TODAY]);
    await saveRecurring(db, terms({ startsOn: TODAY, cadence: 'weekly' }), id, TODAY);
    expect((await recurringById(db, id))?.nextRunOn).toBe('2026-12-23');

    await db.execute(`UPDATE recurring_invoices SET last_run_on = NULL, starts_on = '2026-12-14', next_run_on = '2026-12-14'`);
    await saveRecurring(db, terms({ startsOn: '2026-12-14', cadence: 'weekly', dueDays: 7 }), id, TODAY);
    expect((await recurringById(db, id))?.nextRunOn).toBe('2026-12-14');
  });

  it('pauses without losing its place, and does not make up for what passed', async () => {
    const id = await saveRecurring(db, terms({ startsOn: '2026-12-20' }), undefined, TODAY);
    await pauseRecurring(db, (await recurringById(db, id))!, true, TODAY);
    expect(await recurringById(db, id)).toMatchObject({ paused: true });
    await pauseRecurring(db, (await recurringById(db, id))!, false, '2027-03-01');
    expect(await recurringById(db, id)).toMatchObject({ paused: false, nextRunOn: '2027-03-20' });
    expect((await sent()).slice(1)).toEqual([
      { type: 'recurring_invoice.pause', data: { id, paused: true } }, { type: 'recurring_invoice.pause', data: { id, paused: false } },
    ]);
  });

  it('lists the next to come first, with paused and ended ones last', async () => {
    const later = await saveRecurring(db, terms({ startsOn: '2027-02-01' }), undefined, TODAY);
    const paused = await saveRecurring(db, terms({ startsOn: '2026-12-17' }), undefined, TODAY);
    await pauseRecurring(db, (await recurringById(db, paused))!, true, TODAY);
    const soon = await saveRecurring(db, terms({ clientId: 'c2', startsOn: '2026-12-18' }), undefined, TODAY);
    const gone = await saveRecurring(db, terms(), undefined, TODAY);
    await deleteRecurring(db, gone);
    expect((await listRecurring(db)).map((r) => r.id)).toEqual([soon, later, paused]);
    expect((await listRecurring(db, 'c2')).map((r) => r.id)).toEqual([soon]);
  });

  it('goes with its client when they are erased, and what was queued about it', async () => {
    const id = await saveRecurring(db, terms(), undefined, TODAY);
    await pauseRecurring(db, (await recurringById(db, id))!, true, TODAY);
    const other = await saveRecurring(db, terms({ clientId: 'c2' }), undefined, TODAY);
    await forgetClient(db, 'c1');
    expect((await listRecurring(db)).map((r) => r.id)).toEqual([other]);
    expect((await sent()).map((o) => o.data.id)).toEqual([other]);
  });

  it('asks for the server’s version once a refused change is given up on', async () => {
    const id = await saveRecurring(db, terms(), undefined, TODAY);
    await dropRefusedRecurring(db, { type: 'client.update', data: { id } });
    expect(await recurringById(db, id)).not.toBeNull();
    await dropRefusedRecurring(db, { type: 'recurring_invoice.save', data: { id } });
    expect(await recurringById(db, id)).toBeNull();
    expect(await pendingResync(db)).toEqual(['recurring_invoices']);
  });
});
