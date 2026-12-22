/**
 * Who may be leaving and how the practice is doing, over the SQL the device
 * runs. The definitions are the server's (internal/insights), and the cases
 * here mirror its integration tests. Run in three zones: the days are the
 * trainer's.
 */

import { atRisk, practiceInsights, type Risk } from '@/features/retention';
import { MemoryDatabase } from './support';

const NOW = new Date(2026, 11, 16, 10, 0);
const at = (day: number, hour = 9, month = 11) => new Date(2026, month, day, hour);

let db: MemoryDatabase;
let n = 0;
beforeEach(async () => {
  db = new MemoryDatabase();
  await db.execute(`INSERT INTO settings (id, low_balance_threshold, inactive_after_days) VALUES ('t', 2, 14)`);
  await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES ('c1','Dana Rivers','active',''), ('c2','Morgan Hale','active','')`);
});
afterEach(() => { db.close(); });

async function session(client: string, start: Date, status = 'completed', sessionStatus = 'scheduled') {
  const id = `s${++n}`;
  await db.execute(`INSERT INTO sessions (id, starts_at, ends_at, status) VALUES (?, ?, ?, ?)`,
    [id, start.toISOString(), new Date(start.getTime() + 3600_000).toISOString(), sessionStatus]);
  await db.execute(`INSERT INTO session_attendees (id, session_id, client_id, status) VALUES (?, ?, ?, ?)`, [`a${n}`, id, client, status]);
}
const workout = (client: string, on: string, deleted: string | null = null) => db.execute(
  `INSERT INTO workout_sessions (id, client_id, performed_on, status, deleted_at) VALUES (?, ?, ?, 'completed', ?)`, [`w${++n}`, client, on, deleted]);
const pack = (client: string, left: number, expires: string | null, status = 'active') => db.execute(
  `INSERT INTO packages (id, client_id, credits_total, credits_remaining, status, expires_at) VALUES (?, ?, 10, ?, ?, ?)`, [`p${++n}`, client, left, status, expires]);
const reasons = async (id: string, now = NOW): Promise<Risk[]> => (await atRisk(db, now)).find((c) => c.id === id)?.reasons ?? [];

describe('clients who have gone quiet', () => {
  it('counts whole days on the wall, whatever the zone', async () => {
    await workout('c1', '2026-12-02');
    expect(await reasons('c1', new Date(2026, 11, 16, 0, 30))).toEqual([{ kind: 'inactive', days: 14 }]);
    expect(await reasons('c1', new Date(2026, 11, 16, 23, 30))).toEqual([{ kind: 'inactive', days: 14 }]);
    expect(await reasons('c1', new Date(2026, 11, 15, 23, 30))).toEqual([]);
  });

  it('counts from the last session or workout, whichever is later, as days', async () => {
    await workout('c1', '2026-11-01');
    await session('c1', at(1, 20));
    expect(await reasons('c1')).toEqual([{ kind: 'inactive', days: 15 }]);
    // In New York 21:00 on the 1st is already the 2nd in UTC.
    await workout('c1', '2026-12-02');
    expect(await reasons('c1')).toEqual([{ kind: 'inactive', days: 14 }]);
    await workout('c1', '2026-12-10', '2026-12-11T00:00:00Z');
    expect(await reasons('c1')).toEqual([{ kind: 'inactive', days: 14 }]);
  });

  it('leaves out anyone booked, archived, or never seen; a place they cancelled is not a booking', async () => {
    await workout('c1', '2026-11-01');
    await session('c1', at(20), 'cancelled');
    expect(await reasons('c1')).toHaveLength(1);
    await session('c1', at(20), 'scheduled');
    expect(await reasons('c1')).toEqual([]);
    await workout('c2', '2026-11-01');
    await db.execute(`UPDATE clients SET status = 'archived' WHERE id = 'c2'`);
    expect(await atRisk(db, NOW)).toEqual([]);
  });

  it('waits 21 days where the practice has not said', async () => {
    await db.execute('UPDATE settings SET inactive_after_days = 0');
    await workout('c1', '2026-11-26');
    expect(await reasons('c1')).toEqual([]);
    expect(await reasons('c1', at(17))).toEqual([{ kind: 'inactive', days: 21 }]);
  });
});

describe('other signs', () => {
  it('sees attendance fall by a third from a floor of three, and no less', async () => {
    for (const day of [1, 3, 8]) await session('c1', at(day, 9, 10)); // the four weeks before
    for (const day of [2, 9]) await session('c1', at(day));
    expect(await reasons('c1')).toEqual([{ kind: 'falling_attendance', recent: 2, previous: 3 }]);
    await session('c1', at(14));
    expect(await reasons('c1')).toEqual([]);
    for (const day of [1, 3]) await session('c2', at(day, 9, 10));
    await workout('c2', '2026-12-15');
    expect(await reasons('c2')).toEqual([]);
  });

  it('sees a pack about to end, the soonest first, and only with sessions left on it', async () => {
    await pack('c1', 5, '2026-12-30');
    await pack('c1', 4, '2026-12-16');
    await pack('c2', 9, '2026-12-31');
    await pack('c2', 0, '2026-12-18', 'exhausted');
    expect(await reasons('c1')).toEqual([{ kind: 'pack_expiring', days: 0, credits: 4 }]);
    expect(await reasons('c2')).toEqual([]);
  });

  it('counts what is left to use, and says nothing of someone who never had a pack', async () => {
    await pack('c1', 2, null);
    await pack('c1', 8, '2026-12-01');
    await pack('c1', 8, null, 'void');
    expect(await reasons('c1')).toEqual([{ kind: 'low_credits', credits: 2 }]);
    expect(await reasons('c2')).toEqual([]);
  });
});

describe('the practice', () => {
  it('measures who came back over finished months only', async () => {
    await workout('c1', '2026-09-10');
    await workout('c2', '2026-09-30');
    await workout('c1', '2026-10-02');
    await workout('c1', '2026-11-05');
    const i = await practiceInsights(db, 3, NOW);
    expect(i.from).toBe('2026-10-01');
    expect(i.months.map((m) => [m.month, m.clients, m.returned, m.previous])).toEqual([
      ['2026-10-01', 1, 1, 2], ['2026-11-01', 1, 1, 1], ['2026-12-01', 0, 0, 1],
    ]);
    expect(i.retention).toEqual({ rate: 2 / 3, returned: 2, of: 3 });
    expect(i.lifetime).toEqual({ averageDays: 28, clients: 2 }); // 56 days and 0
  });

  it('puts an evening on the last of the month in that month', async () => {
    await session('c1', new Date(2026, 10, 30, 22));
    expect((await practiceInsights(db, 2, NOW)).months.map((m) => m.clients)).toEqual([1, 0]);
  });

  it('counts how places ended, and when sessions start', async () => {
    for (const day of [7, 14]) await session('c1', at(day, 18));
    await session('c2', at(8, 7), 'no_show');
    await session('c2', at(9, 7), 'late_cancel');
    await session('c2', at(10, 7), 'cancelled', 'cancelled');
    await session('c2', at(20, 7), 'scheduled');
    const i = await practiceInsights(db, 1, NOW);
    expect(i.attendance).toEqual({ completed: 2, noShows: 1, lateCancels: 1, noShowRate: 0.25, lateCancelRate: 0.25 });
    expect(i.busiest).toEqual([
      { weekday: 1, hour: 18, sessions: 2 }, { weekday: 2, hour: 7, sessions: 1 }, { weekday: 3, hour: 7, sessions: 1 },
    ]);
  });

  it('adds up what stands of each client’s payments, taken-back ones left out', async () => {
    await db.execute(`INSERT INTO invoices (id, client_id, status, currency, total_minor) VALUES ('i1','c1','issued','EUR',50000), ('i2','c2','issued','EUR',50000)`);
    const pay = (id: string, invoice: string, minor: number, on: string, reversedBy: string | null = null, reverses: string | null = null) => db.execute(
      `INSERT INTO payments (id, invoice_id, amount_minor, currency, received_on, reversed_by, reverses_id) VALUES (?, ?, ?, 'EUR', ?, ?, ?)`,
      [id, invoice, minor, on, reversedBy, reverses]);
    await pay('a', 'i1', 10_000, '2026-12-01');
    await pay('b', 'i2', 30_000, '2026-12-16');
    await pay('c', 'i2', 9_000, '2026-12-02', 'd');
    await pay('d', 'i2', 9_000, '2026-12-03', null, 'c');
    await pay('e', 'i1', 7_000, '2026-11-30');
    expect((await practiceInsights(db, 1, NOW)).collected).toEqual([
      { clientId: 'c2', name: 'Morgan Hale', minor: 30_000 }, { clientId: 'c1', name: 'Dana Rivers', minor: 10_000 },
    ]);
  });

  it('answers nothing rather than nought for a practice with no history', async () => {
    const i = await practiceInsights(db, 6, NOW);
    expect(i.retention.rate).toBeNull();
    expect(i.lifetime).toEqual({ averageDays: null, clients: 0 });
    expect(i.attendance.noShowRate).toBeNull();
    expect(i.busiest).toEqual([]);
  });
});
