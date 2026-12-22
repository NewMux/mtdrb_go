/** Erasing a client: what this device says first, and that it then forgets. */
import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { eraseClient, erasePreview, nameMatches } from '@/features/erasure';
import { pull } from '@/sync/engine';
import { enqueue } from '@/sync/outbox';

const NAME = 'Zebedee Rivers';

async function seed(db: MemoryDatabase) {
  const about = `VALUES ('%', 'c1'`;
  for (const [table, columns, values] of [
    ['clients', 'id, full_name, phone, notes', `VALUES ('c1', '${NAME}', '+97333', 'Zebedee likes mornings'), ('c2', 'Leo', NULL, '')`],
    ['biometric_entries', 'id, client_id, measured_on, notes', `${about}, '2026-01-01', 'Zebedee')`],
    ['progress_photos', 'id, client_id, media_id, pose, taken_on', `${about}, 'm', 'front', '2026-01-01')`],
    ['photo_queue', 'id, client_id, pose, taken_on, file, content_type, created_at', `${about}, 'front', '2026-01-01', 'f.jpeg', 'image/jpeg', '')`],
    ['client_goals', 'id, client_id, kind, metric, direction, title, starts_on', `${about}, 'custom', 'custom', 'increase', 'Zebedee runs', '2026-01-01')`],
    ['client_notes', 'id, client_id, body, noted_at', `${about}, 'Zebedee', '')`],
    ['client_injuries', 'id, client_id, body_area, title', `${about}, 'knee', 'Zebedee''s knee')`],
    ['parq_responses', 'id, client_id', `${about})`],
    ['waiver_signatures', 'id, client_id, signed_name', `${about}, '${NAME}')`],
    ['program_assignments', 'id, client_id', `${about})`],
    ['workout_sessions', 'id, client_id, notes', `VALUES ('w1', 'c1', 'Zebedee'), ('w2', 'c2', '')`],
    ['set_logs', 'id, workout_session_id, exercise_id, set_index', `VALUES ('s1', 'w1', 'e', 1), ('s2', 'w2', 'e', 1)`],
    ['workout_exercises', 'id, workout_session_id, slot_id, exercise_id', `VALUES ('x1', 'w1', 'a', 'e')`],
    ['invoices', 'id, client_id, status, total_minor', `VALUES ('i1', 'c1', 'issued', 100), ('i2', 'c1', 'paid', 100)`],
    ['packages', 'id, client_id, credits_remaining, status', `VALUES ('p1', 'c1', 4, 'active'), ('p2', 'c1', 9, 'refunded')`],
    ['session_attendees', 'id, session_id, client_id, status', `VALUES ('a1', 'ses', 'c1', 'scheduled'), ('a2', 'ses', 'c1', 'completed')`],
  ] as const) await db.execute(`INSERT INTO ${table} (${columns}) ${values.replace('%', `${table}1`)}`);

  await enqueue(db, 'o1', 'client.update', { client_id: 'c1', phone: '1' });
  await enqueue(db, 'o2', 'workout.log_set', { workout_id: 'w1' });
  await enqueue(db, 'o3', 'goal.status', { goal_id: 'client_goals1', status: 'achieved' });
  await enqueue(db, 'o4', 'injury.status', { injury_id: 'client_injuries1', status: 'resolved' });
  await enqueue(db, 'o5', 'payment.record', { invoice_id: 'i1', amount_minor: 50, notes: 'Zebedee', reference: 'Zebedee' });
  await enqueue(db, 'o6', 'attendance.mark', { attendee_id: 'a1', status: 'completed', notes: 'Zebedee' });
  await enqueue(db, 'o7', 'workout.log_set', { workout_id: 'w2' });
}

/** Every place the person is still named or their rows still stand. */
async function traces(db: MemoryDatabase): Promise<string[]> {
  const tables = await db.select<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const found: string[] = [];
  for (const { name } of tables) {
    if (JSON.stringify(await db.select(`SELECT * FROM ${name}`)).includes('Zebedee')) found.push(name);
  }
  return found;
}

async function expectForgotten(db: MemoryDatabase) {
  expect(await traces(db)).toEqual([]);
  for (const table of ['photo_queue', 'progress_photos', 'parq_responses', 'program_assignments', 'workout_exercises']) {
    expect([table, await db.select(`SELECT * FROM ${table}`)]).toEqual([table, []]);
  }
  // Leo's training, and the facts the books need, are still here.
  expect(await db.select('SELECT id FROM set_logs')).toEqual([{ id: 's2' }]);
  expect((await db.select<{ id: string }>('SELECT id FROM outbox ORDER BY id')).map((o) => o.id)).toEqual(['o5', 'o6', 'o7']);
  expect(await db.select('SELECT id FROM invoices')).toHaveLength(2);
}

describe('erasing a client', () => {
  let db: MemoryDatabase;
  beforeEach(async () => { db = new MemoryDatabase(); await seed(db); });
  afterEach(() => { db.close(); });
  const api = (handler: Parameters<typeof stubFetch>[0]) => {
    const { fetch, calls } = stubFetch(handler);
    return { calls, api: new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }) };
  };

  it('says first what is still open with them', async () => {
    expect(await erasePreview(db, 'c1')).toEqual({ name: NAME, openInvoices: 1, unusedCredits: 4, bookings: 1 });
    expect(nameMatches('  zebedee   RIVERS ', NAME)).toBe(true);
    expect(nameMatches('Zebedee', NAME)).toBe(false);
    expect(nameMatches('', '')).toBe(false);
  });

  it('forgets them here as soon as the server has', async () => {
    const { api: server, calls } = api(() => ({ status: 200, body: { client_id: 'c1', erased_at: '2026-12-01T00:00:00Z', removed: {}, kept: {} } }));
    await eraseClient(db, server, 'c1', NAME);
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ full_name: NAME });
    await expectForgotten(db);
    expect(await erasePreview(db, 'c1')).toBeNull();
  });

  it('keeps everything when the server refuses', async () => {
    const { api: server } = api(() => ({ status: 403, body: { error: { code: 'forbidden', message: 'no' } } }));
    await expect(eraseClient(db, server, 'c1', NAME)).rejects.toMatchObject({ status: 403 });
    expect((await traces(db)).length).toBeGreaterThan(5);
  });

  it('forgets one erased on another device', async () => {
    const { api: server } = api(() => ({
      status: 200,
      body: {
        cursor: 'x', has_more: false, server_time: '',
        changes: [{ collection: 'clients', rows: [{
          id: 'c1', full_name: 'Erased client', phone: null, email: null, notes: '', status: 'archived',
          deleted_at: '2026-12-01T00:00:00Z', erased_at: '2026-12-01T00:00:00Z',
        }] }],
      },
    }));
    await pull(db, server);
    await expectForgotten(db);
  });
});
