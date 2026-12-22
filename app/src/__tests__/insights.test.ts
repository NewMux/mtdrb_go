/**
 * What the numbers say, over the SQL the device runs.
 *
 * Every figure here ends up in front of a trainer who will act on it: who to
 * message, who to sell to, whether that set was a record. The whole suite
 * runs in three zones (see `test:zones`), because the days are the trainer's.
 */

import {
  adherence, clientFlags, collectedByMonth, inactiveClients, isPersonalRecord, liftRecords, nudges, practiceStats,
  recentPayments, weekGlance,
} from '@/features/insights';
import { inFilter, isUnfinished, listInvoices } from '@/features/billing';
import { MemoryDatabase } from './support';

/** Wednesday 16 December 2026, ten in the morning where the trainer is. */
const NOW = new Date(2026, 11, 16, 10, 0);
const at = (day: number, hour = 9, month = 11) => new Date(2026, month, day, hour);

let db: MemoryDatabase;
beforeEach(async () => {
  db = new MemoryDatabase();
  await db.execute(`INSERT INTO clients (id, full_name, status, notes, created_at) VALUES
    ('c1','Dana Rivers','active','','2026-01-05T09:00:00Z'), ('c2','Morgan Hale','active','','2026-02-05T09:00:00Z')`);
  await db.execute(`INSERT INTO session_types (id, name, duration_minutes, capacity, credit_cost) VALUES ('st','1-on-1',60,1,1)`);
});
afterEach(() => { db.close(); });

let n = 0;
async function session(client: string, start: Date, status: string, sessionStatus = 'scheduled') {
  const id = `s${++n}`;
  await db.execute(`INSERT INTO sessions (id, session_type_id, starts_at, ends_at, status) VALUES (?, 'st', ?, ?, ?)`,
    [id, start.toISOString(), new Date(start.getTime() + 3600_000).toISOString(), sessionStatus]);
  await db.execute(`INSERT INTO session_attendees (id, session_id, client_id, status) VALUES (?, ?, ?, ?)`, [`a${n}`, id, client, status]);
}
async function workout(id: string, client: string, on: string) {
  await db.execute(`INSERT INTO workout_sessions (id, client_id, performed_on, status) VALUES (?, ?, ?, 'completed')`, [id, client, on]);
}
async function set(workoutId: string, reps: number, load: number, extra: { warmup?: boolean; done?: boolean } = {}) {
  await db.execute(
    `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, load_grams, is_warmup, completed) VALUES (?, ?, 'e1', ?, ?, ?, ?, ?)`,
    [`l${++n}`, workoutId, n, reps, load, extra.warmup ? 1 : 0, extra.done === false ? 0 : 1],
  );
}
const invoice = (id: string, client: string, status: string, total: number, due: string | null = null) => db.execute(
  `INSERT INTO invoices (id, client_id, status, currency, total_minor, due_date) VALUES (?, ?, ?, 'EUR', ?, ?)`, [id, client, status, total, due]);

describe('nudges', () => {
  // Sessions in hand, so that a renewal is only suggested where a test wants one.
  beforeEach(async () => {
    await db.execute(`INSERT INTO packages (id, client_id, credits_total, credits_remaining, status) VALUES
      ('full1','c1',10,9,'active'), ('full2','c2',10,9,'active')`);
  });
  const kinds = async () => (await nudges(db, 2, NOW)).map((x) => x.kind);

  it('has nothing to say on a quiet day', async () => {
    expect(await kinds()).toEqual([]);
  });

  it('counts sessions that ended unmarked this past week, and no others', async () => {
    await session('c1', at(15), 'scheduled');
    await session('c2', at(14), 'scheduled');
    await session('c1', at(15), 'completed');
    await session('c1', at(15), 'scheduled', 'cancelled');
    await session('c1', at(17), 'scheduled'); // still to come
    await session('c1', at(5), 'scheduled'); // older than a week
    expect((await nudges(db, 2, NOW)).find((x) => x.kind === 'unmarked')?.count).toBe(2);
  });

  it('puts money first: overdue, then a sale to finish, then renewals', async () => {
    await invoice('i1', 'c1', 'issued', 30_000, '2026-12-01');
    await invoice('i2', 'c2', 'draft', 20_000);
    await db.execute(`UPDATE packages SET credits_remaining = 1 WHERE id = 'full1'`);
    expect(await kinds()).toEqual(['overdue', 'draft', 'renew']);
  });

  it('takes a dropped sale straight to its draft', async () => {
    await invoice('i2', 'c2', 'draft', 20_000);
    const [draft] = await nudges(db, 2, NOW);
    expect(draft).toMatchObject({ kind: 'draft', invoiceId: 'i2', title: 'Finish the sale to Morgan Hale' });
    expect(draft!.detail).toContain('200');
  });

  it('counts several dropped sales in one line, and forgets a deleted one', async () => {
    await invoice('i1', 'c1', 'draft', 10_000);
    await invoice('i2', 'c2', 'draft', 20_000);
    await invoice('i3', 'c2', 'draft', 30_000);
    await db.execute(`UPDATE invoices SET deleted_at = '2026-12-10' WHERE id = 'i3'`);
    const drafts = (await nudges(db, 2, NOW)).filter((x) => x.kind === 'draft');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ count: 2, title: '2 sales to finish' });
    expect(drafts[0]!.invoiceId).toBeUndefined();
  });

  it('names three renewals and folds the rest into one line', async () => {
    for (let i = 0; i < 5; i++) {
      await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES (?, ?, 'active', '')`, [`r${i}`, `Client ${i}`]);
      await db.execute(`INSERT INTO packages (id, client_id, credits_total, credits_remaining, status) VALUES (?, ?, 10, 1, 'active')`, [`rp${i}`, `r${i}`]);
    }
    const renew = (await nudges(db, 2, NOW)).filter((x) => x.kind === 'renew');
    expect(renew).toHaveLength(4);
    expect(renew[3]).toMatchObject({ key: 'renew-more', count: 2 });
    expect(renew[3]!.clientId).toBeUndefined();
  });
});

describe('a dropped sale', () => {
  it('is in no filter but "all", which is why it is shown on its own', async () => {
    await invoice('i1', 'c1', 'draft', 10_000);
    await invoice('i2', 'c1', 'issued', 10_000);
    const rows = await listInvoices(db);
    const draft = rows.find((r) => r.id === 'i1')!;
    expect((['open', 'overdue', 'paid', 'void', 'all'] as const).filter((f) => inFilter(draft, f, '2026-12-16'))).toEqual(['all']);
    expect(rows.filter(isUnfinished).map((r) => r.id)).toEqual(['i1']);
  });
});

describe('clients who have gone quiet', () => {
  it('counts whole days on the wall, whatever the zone', async () => {
    await workout('w1', 'c1', '2026-12-02');
    expect(await inactiveClients(db, 14, new Date(2026, 11, 16, 0, 30))).toMatchObject([{ id: 'c1', days: 14 }]);
    expect(await inactiveClients(db, 14, new Date(2026, 11, 16, 23, 30))).toMatchObject([{ id: 'c1', days: 14 }]);
    expect(await inactiveClients(db, 14, new Date(2026, 11, 15, 23, 30))).toEqual([]);
  });

  it('counts from the last session or workout, whichever is later', async () => {
    await workout('w1', 'c1', '2026-11-01');
    await session('c1', at(1, 20), 'completed');
    expect(await inactiveClients(db, 14, NOW)).toMatchObject([{ id: 'c1', days: 15 }]);
  });

  it('compares days, not clocks: an evening session is not later than the next day\'s workout', async () => {
    // In New York 21:00 on the 1st is already the 2nd in UTC.
    await session('c1', at(1, 21), 'completed');
    await workout('w1', 'c1', '2026-12-02');
    expect(await inactiveClients(db, 14, NOW)).toMatchObject([{ id: 'c1', days: 14, last: '2026-12-02' }]);
  });

  it('leaves out anyone booked, archived, or never seen', async () => {
    await workout('w1', 'c1', '2026-11-01');
    await session('c1', at(20), 'scheduled');
    expect(await inactiveClients(db, 14, NOW)).toEqual([]);
    await workout('w2', 'c2', '2026-11-01');
    await db.execute(`UPDATE clients SET status = 'archived' WHERE id = 'c2'`);
    expect(await inactiveClients(db, 14, NOW)).toEqual([]);
  });
});

describe('the week at a glance', () => {
  it('runs from Monday to Sunday and leaves cancelled sessions out', async () => {
    await session('c1', at(13), 'completed'); // Sunday, last week
    await session('c1', at(14, 0), 'completed'); // Monday, midnight
    await session('c2', at(18), 'scheduled');
    await session('c2', at(20, 23), 'scheduled');
    await session('c2', at(21, 0), 'scheduled'); // next Monday
    await session('c2', at(18), 'scheduled', 'cancelled');
    expect(await weekGlance(db, NOW)).toMatchObject({ booked: 3, completed: 1, remaining: 2 });
  });

  it('rates attendance on sessions that were due, not on early cancellations', async () => {
    expect((await weekGlance(db, NOW)).attendanceRate).toBeNull();
    await session('c1', at(1), 'completed');
    await session('c1', at(2), 'completed');
    await session('c1', at(3), 'completed');
    await session('c1', at(4), 'no_show');
    await session('c1', at(5), 'early_cancel');
    expect((await weekGlance(db, NOW)).attendanceRate).toBe(0.75);
    expect(await adherence(db, 'c1', 30, NOW)).toEqual({ done: 3, total: 4, rate: 0.75 });
    expect(await adherence(db, 'c2', 30, NOW)).toEqual({ done: 0, total: 0, rate: null });
  });
});

describe('lifts', () => {
  beforeEach(async () => {
    await db.execute(`INSERT INTO exercises (id, name) VALUES ('e1','Back Squat')`);
    await workout('w1', 'c1', '2026-12-01');
    await workout('w2', 'c1', '2026-12-08');
  });

  it('keeps the best set of each day, and says which day was best', async () => {
    await set('w1', 5, 100_000);
    await set('w1', 5, 90_000);
    await set('w2', 5, 105_000);
    await set('w2', 1, 200_000, { warmup: true });
    await set('w2', 1, 200_000, { done: false });
    await set('w2', 20, 150_000); // too many reps to estimate from
    const [squat, ...rest] = await liftRecords(db, 'c1');
    expect(rest).toEqual([]);
    expect(squat).toMatchObject({ name: 'Back Squat', bestLoadGrams: 105_000, bestReps: 5, on: '2026-12-08', sessions: 2 });
    expect(squat!.history.map((h) => [h.on, Math.round(h.e1rm)])).toEqual([['2026-12-01', 116_667], ['2026-12-08', 122_500]]);
  });

  it('calls a set a record only when it beats another day', async () => {
    // Nothing to beat yet.
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 100_000, 5)).toEqual({ e1rm: false, load: false });
    await set('w1', 5, 100_000);
    await set('w2', 5, 140_000);
    // 140 kg earlier today is not the past.
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 105_000, 5)).toEqual({ e1rm: true, load: true });
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 100_000, 5)).toEqual({ e1rm: false, load: false });
    // More reps at the same weight is stronger, and not a heavier lift.
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 100_000, 8)).toEqual({ e1rm: true, load: false });
    // A heavier single can be the reverse.
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 110_000, 1)).toEqual({ e1rm: false, load: true });
    expect(await isPersonalRecord(db, 'c1', 'e1', 'w2', 200_000, 15)).toEqual({ e1rm: false, load: false });
    expect(await isPersonalRecord(db, 'c2', 'e1', 'w2', 200_000, 5)).toEqual({ e1rm: false, load: false });
  });
});

describe('what a client still has to sign', () => {
  it('asks for both until they are on file, and for clearance when it is due', async () => {
    expect((await clientFlags(db, 'c1')).map((f) => f.key)).toEqual(['parq', 'waiver']);
    await db.execute(`INSERT INTO parq_responses (id, client_id, completed_at, requires_clearance) VALUES ('q1','c1','2026-12-01T09:00:00Z',1)`);
    await db.execute(`INSERT INTO waiver_signatures (id, client_id, signed_at) VALUES ('v1','c1','2026-12-01T09:00:00Z')`);
    expect((await clientFlags(db, 'c1')).map((f) => f.key)).toEqual(['clearance']);
    await db.execute(`UPDATE parq_responses SET cleared_at = '2026-12-05T09:00:00Z'`);
    expect(await clientFlags(db, 'c1')).toEqual([]);
  });
});

describe('the business', () => {
  const pay = (id: string, on: string, minor: number, extra: { reversedBy?: string; reverses?: string } = {}) => db.execute(
    `INSERT INTO payments (id, invoice_id, client_id, amount_minor, currency, instrument, received_on, reversed_by, reverses_id, created_at)
     VALUES (?, 'i1', 'c1', ?, 'EUR', 'cash', ?, ?, ?, ?)`, [id, minor, on, extra.reversedBy ?? null, extra.reverses ?? null, `${on}T10:00:00Z`]);

  it('totals money by the month it was received, with a zero for an empty month', async () => {
    await invoice('i1', 'c1', 'settled', 90_000);
    await pay('p1', '2026-12-01', 10_000);
    await pay('p2', '2026-11-30', 20_000);
    await pay('p3', '2026-09-30', 50_000); // before the window
    await pay('p4', '2026-12-02', 70_000, { reversedBy: 'p5' });
    await pay('p5', '2026-12-03', 70_000, { reverses: 'p4' });
    expect((await collectedByMonth(db, 3, NOW)).map((m) => [m.month, m.minor])).toEqual([['2026-10', 0], ['2026-11', 20_000], ['2026-12', 10_000]]);
    // A payment taken back is no longer money received, and neither is its correction.
    expect((await recentPayments(db)).map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('crosses the new year', async () => {
    await invoice('i1', 'c1', 'settled', 90_000);
    await pay('p1', '2026-12-31', 10_000);
    expect((await collectedByMonth(db, 2, new Date(2027, 0, 5))).map((m) => [m.month, m.minor])).toEqual([['2026-12', 10_000], ['2027-01', 0]]);
  });

  it('sums up the practice this month', async () => {
    expect(await practiceStats(db, NOW)).toEqual({
      activeClients: 2, newThisMonth: 0, sessionsThisMonth: 0, noShowRate: null, prepaidCredits: 0, averagePackMinor: null,
    });
    await db.execute(`INSERT INTO clients (id, full_name, status, notes, created_at) VALUES ('c3','New Client','active','',?)`, [at(2).toISOString()]);
    await db.execute(`INSERT INTO packages (id, client_id, credits_total, credits_remaining, unit_price_minor, status) VALUES
      ('p1','c1',10,7,5000,'active'), ('p2','c2',20,0,5000,'exhausted'), ('p3','c2',10,-1,0,'active')`);
    await session('c1', at(1, 0), 'completed');
    await session('c1', at(2), 'completed');
    await session('c1', at(3), 'completed');
    await session('c2', at(4), 'no_show');
    await session('c2', new Date(2026, 10, 30, 23), 'no_show'); // last month
    const stats = await practiceStats(db, NOW);
    expect(stats).toMatchObject({ activeClients: 3, newThisMonth: 1, sessionsThisMonth: 3, noShowRate: 0.25, prepaidCredits: 7 });
    expect(stats.averagePackMinor).toBe(50_000);
  });
});
