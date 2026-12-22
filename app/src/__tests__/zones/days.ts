/**
 * Days are the trainer's days, wherever the trainer is.
 *
 * Shared by the suites beside it, each run in its own zone (environment.js),
 * on either side of UTC: the bug this guards against — cutting the day from
 * `toISOString()` — is invisible on a machine set to UTC, which is where it
 * survived. New York is behind UTC, so an evening there is already tomorrow in
 * UTC; Dubai is ahead, so the small hours there are still yesterday.
 */

import { MemoryDatabase } from '../support';
import { recordBiometrics, recordPayment, startWorkout } from '@/features/actions';
import { assignProgram } from '@/features/programs';
import { nudges, weekGlance } from '@/features/insights';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { shortDate } from '@/ui/format';
import { i18nFor } from '@/i18n';
import { daysUntil } from '@/i18n/format';
import * as outbox from '@/sync/outbox';

/**
 * The suite, for a zone already set on the process and a wall-clock moment on
 * Saturday 19 December 2026 that falls on another day in UTC.
 */
export function localDaySuite(zone: string, wallClock: () => Date): void {
  describe(`local days in ${zone}`, () => {
  let db: MemoryDatabase;
  let at: Date;

  beforeEach(async () => {
    at = wallClock();
    db = new MemoryDatabase();
    await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES ('c1','Dana Rivers','active','')`);
  });
  afterEach(() => { db.close(); });

  it('runs in the zone it says', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
  });

  it('is set up across the date line it is testing', () => {
    expect(at.toISOString().slice(0, 10)).not.toBe('2026-12-19');
    expect(localDay(at)).toBe('2026-12-19');
  });

  it('dates a workout, a weigh-in and a payment on the day they happened', async () => {
    const workout = await startWorkout(db, 'c1', { performedOn: at });
    const w = await db.selectOne<{ performed_on: string }>('SELECT performed_on FROM workout_sessions WHERE id = ?', [workout]);
    expect(w?.performed_on).toBe('2026-12-19');

    const entry = await recordBiometrics(db, 'c1', { measuredOn: at, weightGrams: 80_000 });
    const b = await db.selectOne<{ measured_on: string }>('SELECT measured_on FROM biometric_entries WHERE id = ?', [entry]);
    expect(b?.measured_on).toBe('2026-12-19');

    await recordPayment(db, 'inv1', 5_000, 'cash', { currency: 'EUR', receivedOn: at });
    const queued = await outbox.pending(db);
    const payment = queued.find((e) => e.type === 'payment.record');
    expect(payment?.data.received_on).toBe('2026-12-19');
  });

  it('starts an assignment on the day chosen', async () => {
    await db.execute(`INSERT INTO programs (id, name) VALUES ('p1', 'Strength Base')`);
    const id = await assignProgram(db, 'p1', 'c1', at);
    const a = await db.selectOne<{ starts_on: string }>('SELECT starts_on FROM program_assignments WHERE id = ?', [id]);
    expect(a?.starts_on).toBe('2026-12-19');
  });

  it('calls an invoice overdue only once its due day has passed here', async () => {
    const invoice = (id: string, due: string) => db.execute(
      `INSERT INTO invoices (id, client_id, status, currency, total_minor, due_date) VALUES (?, 'c1', 'issued', 'EUR', 5000, ?)`,
      [id, due],
    );
    await invoice('due-today', '2026-12-19');
    await invoice('due-yesterday', '2026-12-18');
    const overdue = (await nudges(db, 2, at)).find((n) => n.kind === 'overdue');
    expect(overdue?.count).toBe(1);
  });

  it('counts the week\'s workouts from Monday here, not Monday in UTC', async () => {
    // Monday 14 December is this week; Sunday the 13th is last week.
    await db.execute(`INSERT INTO workout_sessions (id, client_id, performed_on) VALUES ('w-sun', 'c1', '2026-12-13')`);
    await db.execute(`INSERT INTO workout_sessions (id, client_id, performed_on) VALUES ('w-mon', 'c1', '2026-12-14')`);
    expect((await weekGlance(db, at)).workoutsLogged).toBe(1);
  });

  it('reads a stored day as that day, not the one before', () => {
    expect(parseDay('2026-12-19').getDate()).toBe(19);
    expect(localDay(parseDay('2026-12-19'))).toBe('2026-12-19');
    expect(shortDate('2026-12-19')).toMatch(/19/);
    expect(localDay(addLocalDays(parseDay('2026-03-28'), 2))).toBe('2026-03-30');
  });

  it('counts days to a due date from today here', () => {
    expect(daysUntil('2026-12-19', at)).toBe(0);
    expect(daysUntil('2026-12-20', at)).toBe(1);
    expect(i18nFor('en', 'latn').due('2026-12-18', at)).toBe('1 day overdue');
    expect(i18nFor('en', 'latn').due('2026-12-19', at)).toBe('due today');
  });
});
}
