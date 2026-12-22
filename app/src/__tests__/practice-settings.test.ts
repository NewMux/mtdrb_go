/**
 * The settings screens' own logic: what they read, how a change is saved with
 * and without signal, payment methods, session types, and the renewal
 * threshold every list on the device follows.
 */

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { unsentCount } from '@/db/owner';
import { nudges } from '@/features/insights';
import { flushSetup, formatIban, pendingSetup, validIban } from '@/features/onboarding';
import {
  allSessionTypes, archivePaymentMethod, archiveSessionType, lowBalanceThreshold, paymentMethods, practiceProfile,
  savePaymentMethod, saveSessionType, saveSettings, sessionTypeNameTaken, withPracticeCurrency,
} from '@/features/settings';
import { sessionTypes } from '@/features/scheduling';
import { allZones, searchZones, zoneCity, zoneOffset } from '@/features/timezones';
import { qrPath, QUIET } from '@/ui/qr-path';

let db: MemoryDatabase;
beforeEach(async () => {
  db = new MemoryDatabase();
  await db.execute(
    `INSERT INTO settings (id, business_name, currency, timezone, country, week_start, buffer_minutes,
       low_balance_threshold, working_hours, onboarded_at)
     VALUES ('t1', 'Iron Works', 'BHD', 'Asia/Bahrain', 'BH', 0, 15, 2, '{"1":[["06:00","20:00"]]}', '2026-01-01T00:00:00Z')`,
  );
});
afterEach(() => { db.close(); });

function client(handler: Parameters<typeof stubFetch>[0]) {
  const { fetch, calls } = stubFetch(handler);
  return { api: new ApiClient({ baseUrl: 'http://api.test', tokens: memoryTokens(), fetchImpl: fetch }), calls };
}

async function queued(): Promise<{ type: string; data: Record<string, unknown> }[]> {
  const rows = await db.select<{ type: string; data: string }>('SELECT type, data FROM outbox ORDER BY rowid');
  return rows.map((r) => ({ type: r.type, data: JSON.parse(r.data) as Record<string, unknown> }));
}

describe('the practice as the device knows it', () => {
  it('is null before the first sync rather than a made-up practice', async () => {
    await db.execute('DELETE FROM settings');
    expect(await practiceProfile(db)).toBeNull();
  });

  it('reads the mirrored row', async () => {
    expect(await practiceProfile(db)).toMatchObject({
      businessName: 'Iron Works', currency: 'BHD', currencyLocked: false, workingHours: { 1: [['06:00', '20:00']] },
      bufferMinutes: 15, invoiceDueDays: null, cancellationPolicy: '',
    });
  });

  it('locks the currency once money is recorded in it', async () => {
    await db.execute(`INSERT INTO invoices (id, client_id, status, currency, total_minor, issued_at) VALUES ('i1', 'c1', 'draft', 'BHD', 1, NULL)`);
    expect((await practiceProfile(db))?.currencyLocked).toBe(false);
    await db.execute(`UPDATE invoices SET issued_at = '2026-02-01T00:00:00Z', status = 'issued'`);
    expect((await practiceProfile(db))?.currencyLocked).toBe(true);
  });

  it('locks it too while an invoice repeats in it', async () => {
    await db.execute(`INSERT INTO recurring_invoices (id, client_id, currency, lines, cadence, starts_on) VALUES ('r1', 'c1', 'BHD', '[]', 'monthly', '2026-03-01')`);
    expect((await practiceProfile(db))?.currencyLocked).toBe(true);
    await db.execute(`UPDATE recurring_invoices SET deleted_at = '2026-02-01T00:00:00Z'`);
    expect((await practiceProfile(db))?.currencyLocked).toBe(false);
  });
});

describe('saving settings', () => {
  it('sends the change and says it is saved', async () => {
    const { api, calls } = client(() => ({ status: 200, body: {} }));
    expect(await saveSettings(db, api, { cancellation_policy: '24 hours', invoice_due_days: 14 })).toEqual({ status: 'saved' });
    expect(calls).toHaveLength(1);
    expect(await practiceProfile(db)).toMatchObject({ cancellationPolicy: '24 hours', invoiceDueDays: 14 });
  });

  it('takes how long is too long at once, and 21 days until someone says', async () => {
    expect((await practiceProfile(db))?.inactiveAfterDays).toBe(21);
    const { api, calls } = client(() => ({ status: 200, body: {} }));
    await saveSettings(db, api, { automations: { inactive_after_days: 10 } });
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ automations: { inactive_after_days: 10 } });
    expect((await practiceProfile(db))?.inactiveAfterDays).toBe(10);
  });

  it('keeps it on the device without signal, counted as work not yet sent', async () => {
    const { api } = client(() => { throw new TypeError('network'); });
    expect(await saveSettings(db, api, { low_balance_threshold: 4 })).toEqual({ status: 'queued' });
    expect(await lowBalanceThreshold(db)).toBe(4);
    // Signing out asks about this number before it clears the device.
    expect(await unsentCount(db)).toBe(1);
  });

  it('says queued, not saved, when the server could not take it just now', async () => {
    const { api } = client(() => ({ status: 503, body: { error: { code: 'internal_error', message: 'busy' } } }));
    expect((await saveSettings(db, api, { buffer_minutes: 30 })).status).toBe('queued');
  });

  it('keeps an answer given while the session had ended, for after the next sign-in', async () => {
    const { api } = client(() => ({ status: 401, body: { error: { code: 'token_expired', message: 'signed out' } } }));
    expect((await saveSettings(db, api, { buffer_minutes: 30 })).status).toBe('queued');
    expect(await pendingSetup(db)).toHaveLength(1);
  });

  it('puts the mirror back when the server refuses, and carries its reason', async () => {
    const { api } = client((_url, init) => (init?.method === 'PATCH'
      ? { status: 409, body: { error: { code: 'currency_locked', message: 'fixed' } } }
      : { status: 200, body: { currency: 'BHD' } }));
    const outcome = await saveSettings(db, api, { currency: 'AED' });
    expect(outcome.status === 'refused' && outcome.error.code).toBe('currency_locked');
    expect((await practiceProfile(db))?.currency).toBe('BHD');
    expect(await pendingSetup(db)).toEqual([]);
  });

  it('keeps the amounts in the currency the practice really has', async () => {
    // Changed offline: the device takes it at once, and the account with it.
    const offline = client(() => { throw new TypeError('network'); });
    await saveSettings(db, offline.api, { currency: 'AED' });
    const account = { id: 'u1', currency: 'BHD' };
    const changed = await withPracticeCurrency(db, account);
    expect(changed).toEqual({ id: 'u1', currency: 'AED' });
    expect(await withPracticeCurrency(db, changed!)).toBeNull();

    // Refused later, by the background sync: the account must follow it back.
    const online = client((_url, init) => (init?.method === 'PATCH'
      ? { status: 409, body: { error: { code: 'currency_locked', message: 'fixed' } } }
      : { status: 200, body: { currency: 'BHD' } }));
    await flushSetup(db, online.api);
    expect(await withPracticeCurrency(db, changed!)).toEqual({ id: 'u1', currency: 'BHD' });

    await db.execute('DELETE FROM settings');
    expect(await withPracticeCurrency(db, account)).toBeNull();
  });

  it('clears the due days with null', async () => {
    await saveSettings(db, null, { invoice_due_days: 14 });
    await saveSettings(db, null, { invoice_due_days: null });
    expect((await practiceProfile(db))?.invoiceDueDays).toBeNull();
    expect(await pendingSetup(db)).toEqual([]);
  });
});

describe('payment methods', () => {
  const bank = { kind: 'bank_transfer' as const, label: ' NBB ', details: { iban: 'bh67 bmag 0000 1299 1234 56', swift_bic: ' ' }, instructions: '' };

  it('saves offline, tidied, with one main method at a time', async () => {
    const first = await savePaymentMethod(db, { ...bank, isDefault: true });
    const second = await savePaymentMethod(db, { kind: 'cash', label: 'Cash', details: {}, instructions: '', isDefault: true });
    expect((await paymentMethods(db)).map((m) => [m.id, m.isDefault])).toEqual([[second, true], [first, false]]);
    const op = (await queued())[0]!;
    expect(op.type).toBe('payment_method.save');
    expect(op.data).toMatchObject({ id: first, label: 'NBB', details: { iban: 'BH67BMAG00001299123456' }, is_default: true });
    expect(op.data.details).not.toHaveProperty('swift_bic');
  });

  it('takes an IBAN typed on an Arabic keyboard', () => {
    const typed = formatIban('BH٦٧BMAG٠٠٠٠١٢٩٩١٢٣٤٥٦');
    expect(typed).toBe('BH67 BMAG 0000 1299 1234 56');
    expect(validIban(typed)).toBe(true);
  });

  it('edits in place, and really drops a cleared detail', async () => {
    const id = await savePaymentMethod(db, { ...bank, isDefault: true });
    await savePaymentMethod(db, { id, kind: 'bank_transfer', label: 'NBB', details: { iban: '', account_number: '123' }, instructions: 'x', isDefault: true });
    const [only, ...rest] = await paymentMethods(db);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ id, details: { account_number: '123' }, instructions: 'x' });
    expect(only!.details).not.toHaveProperty('iban');
  });

  it('removes one without bringing it back by a late edit', async () => {
    const id = await savePaymentMethod(db, { ...bank, isDefault: true });
    await archivePaymentMethod(db, id);
    await savePaymentMethod(db, { ...bank, id, isDefault: true });
    expect(await paymentMethods(db)).toEqual([]);
  });
});

describe('session types', () => {
  const group = { name: 'Small group ', durationMinutes: 45, capacity: 4, creditCost: 1, colour: '#FF9500' };

  it('adds one the booking screen offers at once', async () => {
    const id = await saveSessionType(db, group);
    expect(await sessionTypes(db)).toEqual([expect.objectContaining({ id, name: 'Small group', capacity: 4 })]);
    expect(await queued()).toEqual([{ type: 'session_type.save', data: {
      id, name: 'Small group', duration_minutes: 45, capacity: 4, credit_cost: 1, colour: '#FF9500',
    } }]);
  });

  it('will not stop offering the last one', async () => {
    const id = await saveSessionType(db, group);
    expect(await archiveSessionType(db, id, true)).toBe('last');
    const other = await saveSessionType(db, { ...group, name: '1-on-1' });
    expect(await archiveSessionType(db, id, true)).toBe('done');
    expect((await sessionTypes(db)).map((x) => x.id)).toEqual([other]);
    expect((await allSessionTypes(db)).map((x) => [x.id, x.archived])).toEqual([[other, false], [id, true]]);
  });

  it('will not bring one back over a type now using its name', async () => {
    const id = await saveSessionType(db, group);
    await saveSessionType(db, { ...group, name: '1-on-1' });
    await archiveSessionType(db, id, true);
    expect(sessionTypeNameTaken(await allSessionTypes(db), 'small GROUP')).toBe(false);
    await saveSessionType(db, group);
    expect(sessionTypeNameTaken(await allSessionTypes(db), 'small GROUP')).toBe(true);
    expect(await archiveSessionType(db, id, false)).toBe('name_taken');
  });
});

describe('the renewal threshold', () => {
  it('moves who Today says to renew', async () => {
    await db.execute(`INSERT INTO clients (id, full_name, status) VALUES ('c1', 'Dana', 'active')`);
    await db.execute(
      `INSERT INTO packages (id, client_id, name, credits_total, credits_remaining, currency, unit_price_minor, status)
       VALUES ('p1', 'c1', 'Pack', 10, 4, 'BHD', 1000, 'active')`,
    );
    const renewals = async () => (await nudges(db)).filter((n) => n.kind === 'renew').length;
    expect(await renewals()).toBe(0);
    await saveSettings(db, null, { low_balance_threshold: 4 });
    expect(await renewals()).toBe(1);
  });
});

describe('time zones', () => {
  it('offers only names the platform accepts', () => {
    for (const zone of allZones()) expect([zone, zoneOffset(zone)]).not.toEqual([zone, '']);
  });

  it('finds a city, and starts from the one in use', () => {
    expect(searchZones('buenos aires').map(zoneCity)).toContain('Buenos Aires');
    expect(searchZones('bah')[0]).toBe('Asia/Bahrain');
    expect(searchZones('', ['Europe/Dublin', undefined, 'Asia/Dubai']).slice(0, 2)).toEqual(['Europe/Dublin', 'Asia/Dubai']);
    expect(searchZones('nowhere at all')).toEqual([]);
  });
});

describe('the two-step QR code', () => {
  it('draws a square code with its quiet zone', () => {
    const { size, d } = qrPath('otpauth://totp/CoachPulse:sam@example.com?secret=JBSWY3DPEHPK3PXP');
    expect((size - QUIET * 2 - 17) % 4).toBe(0);
    expect(d.startsWith(`M${QUIET} ${QUIET}h1v1h-1z`)).toBe(true);
  });
});
