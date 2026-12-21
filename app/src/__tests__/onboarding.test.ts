/**
 * First run: the root gate, the set-up wizard's offline queue, and the
 * "Get set up" checklist on Today — all against a real SQLite.
 */

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { forgetPractice } from '@/db/forget';
import { getMeta, setMeta } from '@/db/types';
import { createClient } from '@/features/actions';
import {
  dismissChecklist, finishSetup, flushSetup, formatIban, gateRoute, markInvoiceShared, markSetupNeeded,
  needsSetup, passwordStrength, pendingSetup, queueSetup, routeFor, savedStep, saveStep, SETUP_META, setupChecklist,
  validIban, validTrn,
} from '@/features/onboarding';
import { newId } from '@/lib/id';

const owner = { role: 'owner' };
const staff = { role: 'trainer' };

function client(handler: Parameters<typeof stubFetch>[0]) {
  const { fetch, calls } = stubFetch(handler);
  const api = new ApiClient({ baseUrl: 'http://api.test', tokens: memoryTokens(), fetchImpl: fetch });
  return { api, calls };
}

async function withSettings(db: MemoryDatabase, onboardedAt: string | null) {
  await db.execute(
    `INSERT INTO settings (id, business_name, currency, country, vat_rate_bp, week_start, onboarded_at)
     VALUES ('t1', 'Iron Works', 'USD', NULL, 0, 1, ?)`,
    [onboardedAt],
  );
}

describe('the root gate', () => {
  it('sends a signed-out person to the welcome pages, but lets them reach sign-in and sign-up', () => {
    expect(gateRoute({ account: null, needsSetup: false, segment: '(tabs)' })).toBe('/welcome');
    expect(gateRoute({ account: null, needsSetup: false, segment: undefined })).toBe('/welcome');
    expect(gateRoute({ account: null, needsSetup: false, segment: 'onboarding' })).toBe('/welcome');
    for (const segment of ['welcome', 'sign-in', 'sign-up']) {
      expect(gateRoute({ account: null, needsSetup: false, segment })).toBeNull();
    }
  });

  it('keeps an owner with a practice to set up on the wizard', () => {
    expect(gateRoute({ account: owner, needsSetup: true, segment: '(tabs)' })).toBe('/onboarding');
    expect(gateRoute({ account: owner, needsSetup: true, segment: 'sign-up' })).toBe('/onboarding');
    expect(gateRoute({ account: owner, needsSetup: true, segment: 'onboarding' })).toBeNull();
  });

  it('takes a set-up trainer off the signed-out screens, and lets Settings reopen the wizard', () => {
    expect(gateRoute({ account: owner, needsSetup: false, segment: 'sign-in' })).toBe('/');
    expect(gateRoute({ account: owner, needsSetup: false, segment: 'welcome' })).toBe('/');
    expect(gateRoute({ account: owner, needsSetup: false, segment: '(tabs)' })).toBeNull();
    expect(gateRoute({ account: owner, needsSetup: false, segment: 'onboarding' })).toBeNull();
  });
});

describe('the password pages', () => {
  it('lets a signed-out person ask for a link, and follow one signed in or out', () => {
    expect(gateRoute({ account: null, needsSetup: false, segment: 'forgot-password' })).toBeNull();
    expect(gateRoute({ account: null, needsSetup: false, segment: 'reset-password' })).toBeNull();
    expect(gateRoute({ account: owner, needsSetup: false, segment: 'reset-password' })).toBeNull();
    expect(gateRoute({ account: owner, needsSetup: false, segment: 'forgot-password' })).toBe('/');
  });
});

describe('the gate after finishing', () => {
  it('lets the trainer onto Today the moment the wizard is finished', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);
    await markSetupNeeded(db);
    expect(await routeFor(db, owner, '(tabs)')).toBe('/onboarding');
    expect(await routeFor(db, owner, 'sign-up')).toBe('/onboarding');

    await finishSetup(db);

    expect(await routeFor(db, owner, '(tabs)')).toBeNull();
    expect(await routeFor(db, null, '(tabs)')).toBe('/welcome');
    db.close();
  });
});

describe('whether a practice still needs setting up', () => {
  it('knows at once on the device that signed up, before any pull', async () => {
    const db = new MemoryDatabase();
    expect(await needsSetup(db, owner)).toBe(false);
    await markSetupNeeded(db);
    expect(await needsSetup(db, owner)).toBe(true);
    db.close();
  });

  it('learns it from the mirrored settings on another device, and says no until the row arrives', async () => {
    const db = new MemoryDatabase();
    expect(await needsSetup(db, owner)).toBe(false);
    await withSettings(db, null);
    expect(await needsSetup(db, owner)).toBe(true);
    db.close();

    const done = new MemoryDatabase();
    await withSettings(done, '2026-09-01T10:00:00Z');
    expect(await needsSetup(done, owner)).toBe(false);
    done.close();
  });

  it('never asks anyone but the owner', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);
    await markSetupNeeded(db);
    expect(await needsSetup(db, staff)).toBe(false);
    expect(await needsSetup(db, null)).toBe(false);
    db.close();
  });

  it('lets the trainer through once finished here, even before the server has heard', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);
    await markSetupNeeded(db);
    await saveStep(db, 'payment');

    await finishSetup(db, new Date('2026-10-01T08:00:00Z'));

    expect(await needsSetup(db, owner)).toBe(false);
    // A pull that brings back the server's still-null row does not undo it.
    await db.execute('UPDATE settings SET onboarded_at = NULL');
    expect(await needsSetup(db, owner)).toBe(false);
    expect(await savedStep(db)).toBe('practice');
    expect((await pendingSetup(db)).map((r) => `${r.method} ${r.path}`)).toEqual(['POST /v1/settings/onboarded']);
    db.close();
  });
});

describe('the set-up queue', () => {
  it('queues each answer under its own key, in order, and the mirror takes them at once', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);

    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { business_name: 'Rivera Strength', country: 'SA', currency: 'SAR' } });
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio', kind: 'studio' } });
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { vat_registered: true, trn: '300000000000003', working_hours: { 0: [['06:00', '20:00']] } } });

    const queue = await pendingSetup(db);
    expect(queue.map((r) => `${r.method} ${r.path}`)).toEqual(['PATCH /v1/settings', 'POST /v1/locations', 'PATCH /v1/settings']);
    expect(new Set(queue.map((r) => r.key)).size).toBe(3);

    const row = await db.selectOne<Record<string, unknown>>('SELECT * FROM settings');
    expect(row).toMatchObject({
      business_name: 'Rivera Strength', country: 'SA', currency: 'SAR',
      // What the country implies, as the server will decide it.
      vat_rate_bp: 1500, week_start: 0,
      vat_registered: 1, trn: '300000000000003',
    });
    expect(JSON.parse(row!.working_hours as string)).toEqual({ 0: [['06:00', '20:00']] });
    db.close();
  });

  it('leaves the rate alone when the country is answered again unchanged, as the server does', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);
    await db.execute("UPDATE settings SET country = 'AE', vat_rate_bp = 0, week_start = 1");

    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { country: 'AE' } });

    expect(await db.selectOne('SELECT vat_rate_bp, week_start FROM settings')).toEqual({ vat_rate_bp: 0, week_start: 1 });
    db.close();
  });

  it('does not lose an answer given while the one before it is on its way', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { business_name: 'Rivera Strength' } });

    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const bodies: unknown[] = [];
    const slow = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) await held;
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    const api = new ApiClient({ baseUrl: 'http://api.test', tokens: memoryTokens(), fetchImpl: slow });

    const first = flushSetup(db, api);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The next page is answered while the first patch is in flight.
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { vat_registered: false } });
    release();
    await first;
    await flushSetup(db, api);

    expect(bodies).toEqual([{ business_name: 'Rivera Strength' }, { vat_registered: false }]);
    expect(await pendingSetup(db)).toEqual([]);
    db.close();
  });

  it('puts the mirror back to the server\'s settings when a settings answer is refused', async () => {
    const db = new MemoryDatabase();
    await withSettings(db, null);
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { currency: 'KWD' } });
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { business_name: 'Rivera Strength' } });
    expect(await db.selectOne('SELECT currency FROM settings')).toEqual({ currency: 'KWD' });

    const { api } = client((url, init) => {
      if (init?.method === 'PATCH' && url.endsWith('/v1/settings')) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return 'currency' in body
          ? { status: 409, body: { error: { code: 'currency_locked', message: 'money has been recorded' } } }
          : { status: 200, body: {} };
      }
      return {
        status: 200,
        body: { business_name: 'Rivera Strength', currency: 'USD', country: null, vat_rate_bp: 0, week_start: 1 },
      };
    });
    const result = await flushSetup(db, api);

    expect(result.refused.map((r) => r.error.code)).toEqual(['currency_locked']);
    expect(result.sent).toBe(1);
    expect(await db.selectOne('SELECT business_name, currency FROM settings'))
      .toEqual({ business_name: 'Rivera Strength', currency: 'USD' });
    db.close();
  });

  it('sends in order with each key, and empties the queue', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { timezone: 'Asia/Bahrain' } });
    await queueSetup(db, { method: 'POST', path: '/v1/payment-methods', body: { kind: 'bank_transfer', label: 'Bank' } });
    const keys = (await pendingSetup(db)).map((r) => r.key);

    const { api, calls } = client(() => ({ status: 200, body: {} }));
    const result = await flushSetup(db, api);

    expect(result).toEqual({ sent: 2, offline: false, refused: [] });
    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      'PATCH http://api.test/v1/settings', 'POST http://api.test/v1/payment-methods',
    ]);
    expect(calls.map((c) => (c.init?.headers as Record<string, string>)['Idempotency-Key'])).toEqual(keys);
    expect(await pendingSetup(db)).toEqual([]);
    expect(await getMeta(db, SETUP_META.queue)).toBeNull();
    db.close();
  });

  it('sends each request once when the wizard and the background sync flush together', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'POST', path: '/v1/payment-methods', body: { kind: 'bank_transfer', label: 'Bank' } });
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });

    const { api, calls } = client(() => ({ status: 201, body: {} }));
    const [a, b] = await Promise.all([flushSetup(db, api), flushSetup(db, api)]);

    expect(calls.map((c) => c.url)).toEqual(['http://api.test/v1/payment-methods', 'http://api.test/v1/locations']);
    expect(a.sent + b.sent).toBe(2);
    db.close();
  });

  it('waits for a request the server is still processing, rather than dropping it', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });

    const { api } = client(() => ({ status: 409, body: { error: { code: 'request_in_flight', message: 'retry shortly' } } }));
    const result = await flushSetup(db, api);

    expect(result.refused).toEqual([]);
    expect(await pendingSetup(db)).toHaveLength(1);
    db.close();
  });

  it('keeps everything, under the same keys, when there is no signal', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });
    const before = await pendingSetup(db);

    const { api } = client(() => { throw new Error('no signal'); });
    const result = await flushSetup(db, api);

    expect(result.offline).toBe(true);
    expect(result.sent).toBe(0);
    expect(await pendingSetup(db)).toEqual(before);
    db.close();
  });

  it('drops a refused answer so the rest can go, and reports why', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'PATCH', path: '/v1/settings', body: { currency: 'KWD' } });
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });

    const { api, calls } = client((url) => url.endsWith('/v1/settings')
      ? { status: 409, body: { error: { code: 'currency_locked', message: 'money has been recorded' } } }
      : { status: 201, body: { id: 'loc' } });
    const result = await flushSetup(db, api);

    expect(result.sent).toBe(1);
    expect(result.refused.map((r) => [r.request.path, r.error.code])).toEqual([['/v1/settings', 'currency_locked']]);
    // The two answers, then the settings as they stand, for the mirror.
    expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
      'PATCH http://api.test/v1/settings', 'POST http://api.test/v1/locations', 'GET http://api.test/v1/settings',
    ]);
    expect(await pendingSetup(db)).toEqual([]);
    db.close();
  });

  it('stops at a server error worth retrying, and keeps that request first', async () => {
    const db = new MemoryDatabase();
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });
    await queueSetup(db, { method: 'POST', path: '/v1/package-offers', body: { name: '10 sessions' } });

    const { api, calls } = client(() => ({ status: 503, body: { error: { code: 'unavailable', message: 'down' } } }));
    const result = await flushSetup(db, api);

    expect(result).toEqual({ sent: 0, offline: false, refused: [] });
    expect(calls).toHaveLength(1);
    expect((await pendingSetup(db)).map((r) => r.path)).toEqual(['/v1/locations', '/v1/package-offers']);
    db.close();
  });

  it('goes with the practice when the device is handed to another one', async () => {
    const db = new MemoryDatabase();
    await markSetupNeeded(db);
    await queueSetup(db, { method: 'POST', path: '/v1/locations', body: { name: 'Studio' } });
    await markInvoiceShared(db);
    await dismissChecklist(db);

    await forgetPractice(db);

    for (const key of Object.values(SETUP_META)) expect(await getMeta(db, key)).toBeNull();
    db.close();
  });
});

describe('the set-up checklist', () => {
  it('starts with nothing done', async () => {
    const db = new MemoryDatabase();
    const list = await setupChecklist(db);
    expect(list.items.map((i) => i.key)).toEqual(['client', 'goal', 'programme', 'booking', 'package', 'invoice']);
    expect(list.done).toBe(0);
    expect(list.total).toBe(6);
    expect(list.dismissed).toBe(false);
    db.close();
  });

  it('ticks each item off from the local mirror as the trainer acts', async () => {
    const db = new MemoryDatabase();
    const done = async () => (await setupChecklist(db)).items.filter((i) => i.done).map((i) => i.key);

    const clientId = await createClient(db, 'Dana Rivers', { notes: '' });
    expect(await done()).toEqual(['client']);

    await db.execute(`UPDATE clients SET notes = 'Loves heavy days.\nGoal: 100 kg squat' WHERE id = ?`, [clientId]);
    expect(await done()).toEqual(['client', 'goal']);

    await db.execute(`INSERT INTO program_assignments (id, program_id, client_id, status) VALUES (?, ?, ?, 'active')`, [newId(), newId(), clientId]);
    // A cancelled booking is not a booking.
    await db.execute(`INSERT INTO sessions (id, starts_at, status) VALUES (?, '2026-10-02T07:00:00Z', 'cancelled')`, [newId()]);
    expect(await done()).toEqual(['client', 'goal', 'programme']);
    await db.execute(`INSERT INTO sessions (id, starts_at, status) VALUES (?, '2026-10-03T07:00:00Z', 'scheduled')`, [newId()]);
    await db.execute(`INSERT INTO packages (id, client_id, name, credits_total, credits_remaining, status) VALUES (?, ?, '10 sessions', 10, 10, 'active')`, [newId(), clientId]);
    expect(await done()).toEqual(['client', 'goal', 'programme', 'booking', 'package']);

    await markInvoiceShared(db);
    const list = await setupChecklist(db);
    expect(list.done).toBe(6);
    db.close();
  });

  it('does not count a removed client', async () => {
    const db = new MemoryDatabase();
    await db.execute(`INSERT INTO clients (id, full_name, notes, deleted_at) VALUES (?, 'Gone', 'Goal: run', '2026-09-01')`, [newId()]);
    expect((await setupChecklist(db)).done).toBe(0);
    db.close();
  });

  it('stays hidden once dismissed', async () => {
    const db = new MemoryDatabase();
    await dismissChecklist(db);
    expect((await setupChecklist(db)).dismissed).toBe(true);
    db.close();
  });
});

describe('checks on what the trainer types', () => {
  it('rates a password by length first', () => {
    expect(passwordStrength('short')).toBe('short');
    expect(passwordStrength('aaaaaaaaaaaa')).toBe('weak');
    expect(passwordStrength('aaaaaaaaaaa1')).toBe('fair');
    expect(passwordStrength('Squat-Day-2026')).toBe('strong');
    expect(passwordStrength('correct horse battery staple')).toBe('strong');
  });

  it('checks an IBAN with its mod-97 digits', () => {
    expect(validIban('AE07 0331 2345 6789 0123 456')).toBe(true);
    expect(validIban('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(validIban('BH67BMAG00001299123456')).toBe(true);
    // One digit off.
    expect(validIban('AE07 0331 2345 6789 0123 457')).toBe(false);
    expect(validIban('not an iban')).toBe(false);
    expect(formatIban('ae070331234567890123456')).toBe('AE07 0331 2345 6789 0123 456');
  });

  it('checks a TRN for its country', () => {
    expect(validTrn('AE', '100-1234-5670-0003')).toBe(true);
    expect(validTrn('AE', '310123456700003')).toBe(false);
    expect(validTrn('SA', '310123456700003')).toBe(true);
    expect(validTrn('BH', '12345')).toBe(false);
    expect(validTrn(null, '123456789012345')).toBe(true);
  });
});

describe('the device that signed up', () => {
  it('records the flag where forgetPractice can find it', async () => {
    const db = new MemoryDatabase();
    await setMeta(db, 'ui.prefs', '{}');
    await markSetupNeeded(db);
    expect(await getMeta(db, 'onboarding.needed')).toBe('1');
    db.close();
  });
});
