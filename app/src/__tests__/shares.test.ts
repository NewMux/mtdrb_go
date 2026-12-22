import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { seedDemo } from '@/demo/seed';
import {
  defaultReportMonth, demoShareLinks, firstName, goalLine, heldBack, isEmptyReport, measureChange, progressReport, recapText,
  revokeShareLink, setText, shareLinks, shareRecap, shareReport, stepMonth, workoutRecap, workoutRecords,
  type Recap, type Report,
} from '@/features/shares';
import { i18nFor } from '@/i18n';
import { localDay } from '@/lib/day';
import * as outbox from '@/sync/outbox';

// The server's own tests read this file too, so the preview a trainer approves
// and the page their client opens cannot come to say different things.
interface Scenario {
  now: string; month: string; business: string; client: string; message: string;
  first_names: Record<string, string>;
  sessions: { at: string; status: string }[];
  workouts: {
    on: string; status: string; shared?: boolean; notes?: Record<string, string>;
    sets: { exercise: string; reps: number | null; load: number | null; warmup?: boolean; done?: boolean; note?: string }[];
  }[];
  measurements: { on: string; weight?: number; fat?: number; sites?: Record<string, number> }[];
  goals: {
    title: string; kind: string; metric: string; direction: string; unit?: string; exercise?: string; site?: string;
    distance?: number; baseline?: number; target?: number; current?: number; current_on?: string;
    starts: string; due?: string; status?: string; achieved_at?: string;
  }[];
  report: Report; recap: Recap; goals_without_measurements: string[];
}

const scenario = JSON.parse(
  readFileSync(join(__dirname, '../../../internal/shares/testdata/scenario.json'), 'utf8'),
) as Scenario;

const CLIENT = 'client-1';
const en = i18nFor('en', 'latn');

async function history(): Promise<{ db: MemoryDatabase; shared: string }> {
  const db = new MemoryDatabase();
  let n = 0;
  // Ordered like the UUIDv7s a device mints.
  const id = () => `id-${String(++n).padStart(6, '0')}`;
  let shared = '';
  await db.execute('INSERT INTO settings (id, business_name) VALUES (?, ?)', ['tenant', scenario.business]);
  await db.execute(`INSERT INTO clients (id, full_name, status) VALUES (?, ?, 'active')`, [CLIENT, scenario.client]);
  for (const name of new Set(scenario.workouts.flatMap((w) => w.sets.map((s) => s.exercise)))) {
    await db.execute('INSERT INTO exercises (id, name, category, is_custom) VALUES (?, ?, ?, 0)', [name, name, 'other']);
  }
  for (const s of scenario.sessions) {
    const sessionId = id();
    await db.execute(`INSERT INTO sessions (id, starts_at, status) VALUES (?, ?, 'scheduled')`, [sessionId, s.at]);
    await db.execute('INSERT INTO session_attendees (id, session_id, client_id, status) VALUES (?, ?, ?, ?)', [id(), sessionId, CLIENT, s.status]);
  }
  for (const w of scenario.workouts) {
    const workoutId = id();
    if (w.shared) shared = workoutId;
    await db.execute('INSERT INTO workout_sessions (id, client_id, performed_on, status) VALUES (?, ?, ?, ?)', [workoutId, CLIENT, w.on, w.status]);
    for (const [i, s] of w.sets.entries()) {
      await db.execute(
        `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, load_grams, is_warmup, completed, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id(), workoutId, s.exercise, i + 1, s.reps, s.load, s.warmup ? 1 : 0, s.done === false ? 0 : 1, s.note ?? ''],
      );
    }
    for (const [exercise, note] of Object.entries(w.notes ?? {})) {
      await db.execute('INSERT INTO workout_exercises (id, workout_session_id, slot_id, exercise_id, notes) VALUES (?, ?, ?, ?, ?)',
        [id(), workoutId, exercise, exercise, note]);
    }
  }
  for (const m of scenario.measurements) {
    await db.execute(
      'INSERT INTO biometric_entries (id, client_id, measured_on, weight_grams, body_fat_bp, circumferences) VALUES (?, ?, ?, ?, ?, ?)',
      [id(), CLIENT, m.on, m.weight ?? null, m.fat ?? null, JSON.stringify(m.sites ?? {})]);
  }
  for (const g of scenario.goals) {
    await db.execute(
      `INSERT INTO client_goals (id, client_id, kind, metric, direction, title, exercise_id, site, distance_metres, custom_unit,
         baseline_value, target_value, current_value, current_on, starts_on, target_date, status, achieved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id(), CLIENT, g.kind, g.metric, g.direction, g.title, g.exercise ?? null, g.site ?? null, g.distance ?? null, g.unit ?? '',
        g.baseline ?? null, g.target ?? null, g.current ?? null, g.current_on ?? null, g.starts, g.due ?? null,
        g.status ?? 'active', g.achieved_at ?? null]);
  }
  return { db, shared };
}

const reportOptions = {
  month: scenario.month, message: scenario.message, includeMeasurements: true, units: 'kg' as const,
};

describe('what a shared page says', () => {
  it('is the page the server builds, for a month', async () => {
    const { db } = await history();
    expect(await progressReport(db, CLIENT, reportOptions, new Date(scenario.now))).toEqual(scenario.report);

    const private_ = await progressReport(db, CLIENT, { ...reportOptions, includeMeasurements: false }, new Date(scenario.now));
    expect(private_.measurements).toEqual([]);
    expect(private_.goals.map((g) => g.title)).toEqual(scenario.goals_without_measurements);
    db.close();
  });

  it('is the page the server builds, for a workout', async () => {
    const { db, shared } = await history();
    const options = { message: scenario.message, includeNotes: true, minutes: 52, units: 'kg' as const };
    expect(await workoutRecap(db, shared, options)).toEqual(scenario.recap);

    // The trainer's notes are theirs unless they say otherwise.
    const without = JSON.stringify(await workoutRecap(db, shared, { ...options, includeNotes: false }));
    expect(without).not.toContain('Brace');
    expect(without).not.toContain('Slowed');
    expect(await workoutRecap(db, 'elsewhere', options)).toBeNull();
    db.close();
  });

  it('stops at today while the month is running', async () => {
    const { db } = await history();
    const r = await progressReport(db, CLIENT, reportOptions, new Date(2026, 10, 12, 12));
    expect([r.to, r.complete]).toEqual(['2026-11-12', false]);
    expect(r.training.workouts).toBe(1);
    expect(isEmptyReport(r)).toBe(false);
    expect(isEmptyReport(await progressReport(db, CLIENT, { ...reportOptions, month: '2026-03-01' }, new Date(scenario.now)))).toBe(true);
    db.close();
  });

  it.each(Object.entries(scenario.first_names))('calls %s "%s"', (full, first) => {
    expect(firstName(full)).toBe(first);
  });
});

// The summary used to compare a workout with every other one, later ones
// included, so opening an old workout after a better one hid the record it set.
it('judges a workout against what came before it, not after', async () => {
  const { db } = await history();
  const first = await db.selectOne<{ id: string }>(`SELECT id FROM workout_sessions WHERE performed_on = '2026-10-28'`);
  expect((await workoutRecords(db, first!.id)).map((r) => [r.exercise, r.previous_e1rm_grams, r.e1rm_grams]))
    .toEqual([['Back Squat', 116667, 120000]]);
  db.close();
});

describe('in words', () => {
  it('writes a recap as a message for when there is no signal', () => {
    const text = recapText(scenario.recap, en);
    expect(text).toContain('Abdul Rahman');
    expect(text).toContain('• Back Squat: 110 kg × 3, 100 kg × 20\n  Brace earlier\n  Slowed on the last rep');
    expect(text).toContain('4 sets · 3,140 kg lifted');
    expect(text).toContain('Bench Press');
    expect(text).not.toContain('Khalid');
  });

  it('writes sets, goals and changes', () => {
    expect(setText({ reps: 12, load_grams: null }, 'kg', en)).toBe('12 reps');
    expect(setText({ reps: 1, load_grams: 0 }, 'kg', en)).toBe('1 rep');
    expect(setText({ reps: null, load_grams: 20000 }, 'lb', en)).toBe('44.1 lb');
    expect(goalLine(scenario.report.goals[4]!, 'kg', en)).toBe('Not measured yet · started at 32:00 · target 27:30');
    expect(scenario.report.measurements.map((m) => measureChange(m, 'kg', en))).toEqual(['−1.1 kg', '−2 cm', null, '−0.8 cm']);
  });

  it('offers last month in the first week of a new one', () => {
    expect(defaultReportMonth(new Date(2027, 0, 3))).toBe('2026-12-01');
    expect(defaultReportMonth(new Date(2027, 0, 8))).toBe('2027-01-01');
    expect(stepMonth('2027-01-01', -1)).toBe('2026-12-01');
  });
});

it('asks the server for links the way the spec says', async () => {
  const { fetch, calls } = stubFetch((url) => ({ status: url.endsWith('share-links') ? 200 : 201, body: { share_links: [], url: 'https://x' } }));
  const api = new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch });
  await shareRecap(api, 'w1', { message: ' Hi ', includeNotes: false, minutes: null, units: 'lb' });
  await shareReport(api, 'c1', { ...reportOptions, includeMeasurements: false });
  await shareLinks(api, 'c1');
  await revokeShareLink(api, 'l1');
  expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url.replace('https://api.test', '')}`)).toEqual([
    'POST /v1/workouts/w1/share', 'POST /v1/clients/c1/progress-report/share',
    'GET /v1/clients/c1/share-links', 'DELETE /v1/share-links/l1',
  ]);
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ message: 'Hi', include_notes: false, duration_minutes: null, units: 'lb' });
  expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({
    month: '2026-11-01', message: scenario.message, include_measurements: false, units: 'kg',
  });
});

// A refused set is still in the preview and will never be on the page.
it('holds a page back while this device has what the server lacks', async () => {
  const db = new MemoryDatabase();
  expect(await heldBack(db)).toBeNull();
  await db.execute(
    `INSERT INTO outbox (id, type, data, queued_at, status, attempts) VALUES ('op-1', 'set.log', '{}', '2026-12-01T10:00:00Z', 'pending', 0)`);
  expect(await heldBack(db)).toBe('waiting');
  await db.execute(`UPDATE outbox SET status = 'rejected' WHERE id = 'op-1'`);
  expect(await heldBack(db)).toBe('refused');
  await outbox.discard(db, 'op-1');
  expect(await heldBack(db)).toBeNull();
  db.close();
});

it('has something to show in the demo', async () => {
  const db = new MemoryDatabase();
  await seedDemo(db);
  const dana = await db.selectOne<{ id: string }>(`SELECT id FROM clients WHERE full_name = 'Dana Rivers'`);
  const report = await progressReport(db, dana!.id, { ...reportOptions, month: localDay() });
  expect(report.goals.length).toBeGreaterThan(0);
  expect(report.business_name).toBe('Rivera Strength');
  const links = await demoShareLinks(db, dana!.id);
  expect(links.map((l) => l.kind)).toEqual(['workout', 'progress_report']);
  const recap = await workoutRecap(db, links[0]!.workout_id!, { message: '', includeNotes: false, minutes: null, units: 'kg' });
  expect(recap!.sets).toBe(9);
  db.close();
});
