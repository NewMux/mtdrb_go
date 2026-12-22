/**
 * Client goals: the arithmetic of progress, the form that makes a goal, the
 * offline write path, and the places goals surface (nudges, the checklist,
 * programme suggestions, the demo practice).
 *
 * Real SQLite throughout; progress is read from the same weigh-ins, sets and
 * attendance the profile charts are drawn from.
 */

import { MemoryDatabase } from './support';
import { migrate } from '@/db/migrate';
import { seedDemo } from '@/demo/seed';
import {
  computeProgress, deleteGoal, draftFromForm, emptyForm, formatValue, formFromGoal, goalById, goalProgress,
  GOAL_KINDS, goalsWithProgress, goalTitle, inferDirection, listGoals, parseValue, quickGoal, saveGoal,
  sessionsPerWeek, setGoalStatus, suggestedTemplates, suggestTitle, toDraft, valueText, type Goal, type GoalForm,
} from '@/features/goals';
import { nudges } from '@/features/insights';
import { TEMPLATES } from '@/features/library';
import { sessionPrep } from '@/features/notes';
import { setupChecklist } from '@/features/onboarding';
import { i18nFor } from '@/i18n';
import { activeLanguage, setActiveLanguage } from '@/i18n/active';
import { duration, parseDuration } from '@/ui/format';
import * as outbox from '@/sync/outbox';

const { t } = i18nFor('en', 'latn');
const NOW = new Date(2026, 2, 1, 12); // 1 March 2026, local noon

function goal(partial: Partial<Goal>): Goal {
  return {
    id: 'g1', clientId: 'c1', kind: 'lose_weight', metric: 'body_weight', direction: 'decrease',
    title: 'Lose 6 kg', exerciseId: null, exerciseName: null, site: null, distanceMetres: null,
    customUnit: '', baselineValue: null, targetValue: 82_000, currentValue: null, currentOn: null,
    startsOn: '2026-01-01', targetDate: '2026-04-01', status: 'active', achievedAt: null, notes: '',
    ...partial,
  };
}

describe('progress', () => {
  it('measures a weight-loss goal against a straight line to the deadline', () => {
    // 1 Jan to 1 Apr is 90 days; 1 Mar is day 59, so two thirds of the way.
    const onTrack = computeProgress(goal({}), 88_000, 84_000, '2026-02-28', NOW);
    expect(onTrack.fraction).toBeCloseTo(4 / 6);
    expect(onTrack.expected).toBeCloseTo(59 / 90);
    expect(onTrack.pace).toBe('on_track');
    expect(onTrack.daysLeft).toBe(31);
    // Still 2 kg to go in about 4.4 weeks.
    expect(onTrack.neededPerWeek).toBeCloseTo(-2000 / (31 / 7));

    const behind = computeProgress(goal({}), 88_000, 87_000, '2026-02-28', NOW);
    expect(behind.pace).toBe('behind');

    // A little behind the line is still on track: bodies do not move in straight lines.
    const close = computeProgress(goal({}), 88_000, 84_600, '2026-02-28', NOW);
    expect(close.fraction).toBeCloseTo(3.4 / 6);
    expect(close.pace).toBe('on_track');
  });

  it('knows a target crossed in either direction', () => {
    expect(computeProgress(goal({}), 88_000, 81_500, null, NOW).pace).toBe('reached');
    const gain = goal({ kind: 'gain_muscle', direction: 'increase', targetValue: 88_000 });
    expect(computeProgress(gain, 84_000, 88_200, null, NOW).pace).toBe('reached');
    expect(computeProgress(gain, 84_000, 85_000, null, NOW).fraction).toBeCloseTo(0.25);
    // Going the wrong way is no progress, not negative progress.
    expect(computeProgress(gain, 84_000, 83_000, null, NOW).fraction).toBe(0);
  });

  it('calls a goal past its date and short of it behind', () => {
    const late = computeProgress(goal({ targetDate: '2026-02-20' }), 88_000, 85_000, null, NOW);
    expect(late.daysLeft).toBe(-9);
    expect(late.expected).toBe(1);
    expect(late.pace).toBe('behind');
  });

  it('treats sessions a week as a rate, not a journey', () => {
    const g = goal({ metric: 'sessions_per_week', direction: 'increase', targetValue: 3 });
    expect(computeProgress(g, null, 2, null, NOW)).toMatchObject({ pace: 'behind' });
    expect(computeProgress(g, null, 2, null, NOW).fraction).toBeCloseTo(2 / 3);
    expect(computeProgress(g, null, 3.2, null, NOW)).toMatchObject({ pace: 'reached', fraction: 1 });
  });

  it('says plainly when it cannot measure', () => {
    expect(computeProgress(goal({ targetValue: null }), 88_000, 84_000, null, NOW).pace).toBe('no_target');
    expect(computeProgress(goal({}), 88_000, null, null, NOW).pace).toBe('no_data');
    expect(computeProgress(goal({}), null, 84_000, null, NOW)).toMatchObject({ pace: 'no_data', fraction: null });
    expect(computeProgress(goal({ status: 'achieved' }), 88_000, 82_000, null, NOW).pace).toBe('closed');
    expect(computeProgress(goal({ targetDate: null }), 88_000, 87_900, null, NOW)).toMatchObject({ pace: 'on_track', expected: null });
  });
});

describe('values', () => {
  it('reads what a trainer types in each measure\'s unit', () => {
    expect(parseValue('body_weight', '82.5', 'kg')).toBe(82_500);
    expect(parseValue('lift_1rm', '225', 'lb')).toBe(102_058);
    expect(parseValue('body_fat', '18.5', 'kg')).toBe(1850);
    expect(parseValue('circumference', '81,5', 'kg')).toBe(815);
    expect(parseValue('distance_time', '28:30', 'kg')).toBe(1710);
    expect(parseValue('sessions_per_week', '3', 'kg')).toBe(3);
    expect(parseValue('sessions_per_week', '30', 'kg')).toBeNull();
    expect(parseValue('custom', '٢٥', 'kg')).toBe(25);
    expect(parseValue('body_weight', 'abc', 'kg')).toBeNull();
  });

  it('reads and writes run times', () => {
    expect(parseDuration('30')).toBe(1800);
    expect(parseDuration('1:05:00')).toBe(3900);
    expect(parseDuration('27:75')).toBeNull();
    expect(duration(1710)).toBe('28:30');
    expect(duration(3900)).toBe('1:05:00');
    expect(formatValue('distance_time', 1650, { units: 'kg' })).toBe('27:30');
    expect(formatValue('custom', 20, { units: 'kg', customUnit: 'push-ups' })).toBe('20 push-ups');
  });

  it('decides which way is better', () => {
    expect(inferDirection('gain_muscle', 'body_weight', null, null)).toBe('increase');
    expect(inferDirection('lose_weight', 'body_weight', null, null)).toBe('decrease');
    expect(inferDirection('endurance', 'distance_time', null, null)).toBe('decrease');
    // Both ends known: they decide, whatever was said.
    expect(inferDirection('lose_weight', 'body_weight', 70_000, 74_000, 'decrease')).toBe('increase');
  });
});

describe('the goal form', () => {
  const filled = (patch: Partial<GoalForm>): GoalForm => ({ ...emptyForm('lose_weight', NOW), ...patch });

  it('writes a title from the numbers', () => {
    const result = draftFromForm(filled({ startText: '88', targetText: '82' }), 'c1', 'kg', t);
    expect(result).toMatchObject({ draft: { title: 'Lose 6 kg', baselineValue: 88_000, targetValue: 82_000, targetDate: '2026-05-24' } });

    const lift = draftFromForm({
      ...emptyForm('get_stronger', NOW), exerciseId: 'e1', exerciseName: 'Back Squat', targetText: '100',
    }, 'c1', 'kg', t);
    expect(lift).toMatchObject({ draft: { title: 'Back Squat 100 kg', metric: 'lift_1rm' } });

    const run = draftFromForm({ ...emptyForm('endurance', NOW), distanceText: '5', targetText: '30' }, 'c1', 'kg', t);
    expect(run).toMatchObject({ draft: { title: '5 km under 30:00', distanceMetres: 5000, targetValue: 1800 } });

    const sessions = draftFromForm({ ...emptyForm('general_health', NOW), targetText: '3' }, 'c1', 'kg', t);
    expect(sessions).toMatchObject({ draft: { title: 'Train 3 times a week' } });

    // A title the trainer typed is kept.
    const own = draftFromForm(filled({ targetText: '82', title: 'Wedding fit', titleTouched: true }), 'c1', 'kg', t);
    expect(own).toMatchObject({ draft: { title: 'Wedding fit' } });
  });

  it('refuses a goal that cannot be measured, naming what is missing', () => {
    expect(draftFromForm(filled({}), 'c1', 'kg', t)).toEqual({ error: 'target' });
    expect(draftFromForm(filled({ targetText: '8x' }), 'c1', 'kg', t)).toEqual({ error: 'target' });
    expect(draftFromForm(filled({ startText: '82', targetText: '82' }), 'c1', 'kg', t)).toEqual({ error: 'same' });
    expect(draftFromForm({ ...emptyForm('get_stronger', NOW), targetText: '100' }, 'c1', 'kg', t)).toEqual({ error: 'lift' });
    expect(draftFromForm({ ...emptyForm('endurance', NOW), targetText: '28:00' }, 'c1', 'kg', t)).toEqual({ error: 'distance' });
    // A custom goal may be a words-only goal.
    expect(draftFromForm({ ...emptyForm('custom', NOW), title: 'Pain-free stairs', titleTouched: true }, 'c1', 'kg', t))
      .toMatchObject({ draft: { title: 'Pain-free stairs', targetValue: null } });
  });

  it('opens a saved goal with its own numbers', () => {
    const f = formFromGoal(goal({ baselineValue: 88_000, targetValue: 82_500 }), 'kg');
    expect(f).toMatchObject({ startText: '88', targetText: '82.5', titleTouched: true, title: 'Lose 6 kg' });
  });

  it('turns a set-up wizard answer into a goal', () => {
    expect(quickGoal('', t)).toBeNull();
    // One tap names no lift, site or distance, and the server refuses a goal
    // on those measures without one: such kinds start on a measure that needs
    // nothing more, and the trainer narrows it on the profile.
    expect(quickGoal('get_stronger', t, NOW)).toMatchObject({ kind: 'get_stronger', metric: 'sessions_per_week', title: 'Get stronger', startsOn: '2026-03-01' });
    expect(quickGoal('endurance', t, NOW)).toMatchObject({ kind: 'endurance', metric: 'sessions_per_week' });
    expect(quickGoal('sport_performance', t, NOW)).toMatchObject({ kind: 'sport_performance', metric: 'custom' });
    expect(quickGoal('lose_weight', t, NOW)).toMatchObject({ kind: 'lose_weight', metric: 'body_weight' });
    for (const k of GOAL_KINDS) {
      expect(['lift_1rm', 'circumference', 'distance_time']).not.toContain(quickGoal(k.kind, t, NOW)!.metric);
    }
    // An older draft held the trainer's own words.
    expect(quickGoal('Run a half marathon', t)).toMatchObject({ kind: 'custom', metric: 'custom', title: 'Run a half marathon' });
  });

  it('titles every kind with no target yet', () => {
    for (const k of GOAL_KINDS) {
      const title = suggestTitle(t, { kind: k.kind, metric: k.metrics[0]!, targetValue: null }, 'kg');
      expect(title).not.toContain('goals.');
    }
  });
});

describe('goals on the device', () => {
  let db: MemoryDatabase;

  beforeEach(async () => {
    db = new MemoryDatabase();
    await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES ('c1', 'Dana Rivers', 'active', '')`);
    await db.execute(`INSERT INTO exercises (id, name, category) VALUES ('e1', 'Back Squat', 'squat')`);
  });
  afterEach(() => { db.close(); });

  it('saves offline, edits without touching the status, and removes by soft delete', async () => {
    const id = await saveGoal(db, {
      clientId: 'c1', kind: 'lose_weight', metric: 'body_weight', title: 'Lose 6 kg',
      baselineValue: 88_000, targetValue: 82_000, startsOn: '2026-01-01', targetDate: '2026-04-01',
    });
    let saved = await goalById(db, id);
    expect(saved).toMatchObject({ direction: 'decrease', status: 'active', targetValue: 82_000 });

    const queued = await outbox.pending(db);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.type).toBe('goal.save');
    // The goal's own id travels inside the operation, so the server keeps it.
    expect(queued[0]!.data).toMatchObject({
      id, client_id: 'c1', kind: 'lose_weight', metric: 'body_weight', direction: 'decrease',
      baseline_value: 88_000, target_value: 82_000, exercise_id: null, deleted: false,
    });

    await setGoalStatus(db, id, 'achieved', NOW);
    saved = await goalById(db, id);
    expect(saved?.status).toBe('achieved');
    expect(saved?.achievedAt).toBe(NOW.toISOString());

    // An edit is the whole goal again, but it never reopens an achieved goal.
    await saveGoal(db, { ...toDraft(saved!), title: 'Lose 6 kg for the wedding' });
    saved = await goalById(db, id);
    expect(saved).toMatchObject({ title: 'Lose 6 kg for the wedding', status: 'achieved' });

    const ops = (await outbox.pending(db)).map((o) => o.type);
    expect(ops).toEqual(['goal.save', 'goal.status', 'goal.save']);
    expect((await outbox.pending(db))[1]!.data).toEqual({ goal_id: id, status: 'achieved', achieved_at: NOW.toISOString() });

    await deleteGoal(db, saved!);
    expect(await goalById(db, id)).toBeNull();
    expect(await listGoals(db, 'c1')).toEqual([]);
    const last = (await outbox.pending(db)).at(-1)!;
    expect(last.data).toMatchObject({ id, deleted: true, title: 'Lose 6 kg for the wedding' });
  });

  it('reads weight progress from the weigh-ins, starting from the one before the goal', async () => {
    for (const [on, grams] of [['2025-12-20', 88_500], ['2026-01-01', 88_000], ['2026-02-01', 86_000], ['2026-02-27', 84_000]] as const) {
      await db.execute(`INSERT INTO biometric_entries (id, client_id, measured_on, weight_grams) VALUES (?, 'c1', ?, ?)`, [on, on, grams]);
    }
    const p = await goalProgress(db, goal({}), NOW);
    expect(p).toMatchObject({ baseline: 88_000, current: 84_000, currentOn: '2026-02-27', pace: 'on_track' });

    // A starting point the trainer typed is the one that stands.
    const typed = await goalProgress(db, goal({ baselineValue: 90_000 }), NOW);
    expect(typed.baseline).toBe(90_000);
  });

  it('reads a strength goal from the best estimated max, before the goal and since', async () => {
    const log = async (id: string, on: string, reps: number, kg: number, warmup = 0) => {
      await db.execute(`INSERT OR IGNORE INTO workout_sessions (id, client_id, performed_on, status) VALUES (?, 'c1', ?, 'completed')`, [`w-${on}`, on]);
      await db.execute(
        `INSERT INTO set_logs (id, workout_session_id, exercise_id, set_index, reps, load_grams, is_warmup, completed)
         VALUES (?, ?, 'e1', ?, ?, ?, ?, 1)`,
        [id, `w-${on}`, Number(id.slice(1)), reps, kg * 1000, warmup],
      );
    };
    await log('s1', '2025-12-10', 5, 80); // e1RM 93.3
    await log('s2', '2026-02-10', 5, 90); // e1RM 105
    await log('s3', '2026-02-10', 1, 120, 1); // a warm-up never counts
    const g = goal({ kind: 'get_stronger', metric: 'lift_1rm', direction: 'increase', exerciseId: 'e1', targetValue: 110_000 });
    const p = await goalProgress(db, g, NOW);
    expect(p.baseline).toBe(93_333);
    expect(p.current).toBe(105_000);
    expect(p.fraction).toBeCloseTo((105_000 - 93_333) / (110_000 - 93_333));
  });

  it('counts a training day once, whether booked, logged or both', async () => {
    await db.execute(`INSERT INTO sessions (id, starts_at, status) VALUES ('s1', ?, 'scheduled'), ('s2', ?, 'scheduled')`,
      [new Date(2026, 1, 20, 9).toISOString(), new Date(2026, 1, 24, 9).toISOString()]);
    await db.execute(`INSERT INTO session_attendees (id, session_id, client_id, status) VALUES ('a1', 's1', 'c1', 'completed'), ('a2', 's2', 'c1', 'no_show')`);
    await db.execute(`INSERT INTO workout_sessions (id, client_id, performed_on, status) VALUES
      ('w1', 'c1', '2026-02-20', 'completed'), ('w2', 'c1', '2026-02-26', 'completed'), ('w3', 'c1', '2026-01-02', 'completed')`);
    // Two training days in the four weeks to 1 March: 0.5 a week.
    expect(await sessionsPerWeek(db, 'c1', '2026-01-01', NOW)).toBe(0.5);
    // A goal started a week ago is measured over that week: one day (the
    // no-show does not count) in seven.
    expect(await sessionsPerWeek(db, 'c1', '2026-02-23', NOW)).toBe(1);
  });

  it('nudges about a goal reached and one slipping close to its date', async () => {
    await db.execute(`INSERT INTO clients (id, full_name, status, notes) VALUES ('c2', 'Morgan Hale', 'active', '')`);
    await db.execute(`INSERT INTO biometric_entries (id, client_id, measured_on, weight_grams) VALUES
      ('b1', 'c1', '2026-01-01', 88000), ('b2', 'c1', '2026-02-27', 81500),
      ('b3', 'c2', '2026-01-01', 90000), ('b4', 'c2', '2026-02-27', 89500)`);
    await saveGoal(db, { clientId: 'c1', kind: 'lose_weight', metric: 'body_weight', title: 'Lose 6 kg', targetValue: 82_000, startsOn: '2026-01-01', targetDate: '2026-04-01' });
    await saveGoal(db, { clientId: 'c2', kind: 'lose_weight', metric: 'body_weight', title: 'Lose 8 kg', targetValue: 82_000, startsOn: '2026-01-01', targetDate: '2026-03-10' });
    // Far from its date, a goal behind pace is not yet worth a nudge.
    await saveGoal(db, { clientId: 'c2', kind: 'lose_weight', metric: 'body_fat', title: 'Body fat to 20%', targetValue: 2000, startsOn: '2026-01-01', targetDate: '2026-12-01' });

    const list = await nudges(db, 2, NOW);
    const goalNudges = list.filter((n) => n.kind === 'goal_reached' || n.kind === 'goal_behind');
    expect(goalNudges.map((n) => [n.kind, n.clientId, n.title])).toEqual([
      ['goal_reached', 'c1', 'Dana Rivers reached their goal'],
      ['goal_behind', 'c2', "Morgan Hale’s goal is due in 9 days"],
    ]);

    const withProgress = await goalsWithProgress(db, 'c2', NOW);
    expect(withProgress.map((g) => g.title)).toEqual(['Lose 8 kg', 'Body fat to 20%']);
  });

  it('ticks the set-up checklist once a client has a goal', async () => {
    expect((await setupChecklist(db)).items.find((i) => i.key === 'goal')?.done).toBe(false);
    await saveGoal(db, { clientId: 'c1', kind: 'get_stronger', metric: 'custom', title: 'First pull-up' });
    expect((await setupChecklist(db)).items.find((i) => i.key === 'goal')?.done).toBe(true);
  });
});

describe('goal-aware programming', () => {
  it('offers a starter programme for every kind that has one, and every one exists', () => {
    for (const k of GOAL_KINDS) {
      for (const key of k.templates) expect(TEMPLATES.map((x) => x.key)).toContain(key);
    }
    expect(suggestedTemplates(['lose_weight']).map((x) => x.key)[0]).toBe('metabolic');
    expect(suggestedTemplates(['endurance']).map((x) => x.key)[0]).toBe('engine');
    expect(suggestedTemplates(['rehab', 'mobility']).map((x) => x.key)).toEqual(['return', 'mobility']);
    expect(suggestedTemplates(['custom'])).toEqual([]);
  });

  it('builds the endurance template from the library without repeating an exercise in a day', () => {
    const engine = TEMPLATES.find((x) => x.key === 'engine')!;
    for (const d of engine.days) {
      const names = d.exercises.map((e) => e.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe('the demo practice', () => {
  it('has goals in every state, and gains them on a device seeded before goals', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    await migrate(db);
    await seedDemo(db);
    const rows = await db.select<{ id: string; client: string; title: string; status: string }>(
      `SELECT g.id, c.full_name AS client, g.title, g.status FROM client_goals g JOIN clients c ON c.id = g.client_id`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(6);
    const paces = new Set<string>();
    for (const r of rows) {
      const g = (await goalById(db, r.id))!;
      paces.add((await goalProgress(db, g)).pace);
    }
    expect([...paces]).toEqual(expect.arrayContaining(['on_track', 'behind', 'reached', 'closed']));
    // No goal is left in the coach notes.
    expect(await db.selectOne(`SELECT 1 FROM clients WHERE notes LIKE '%Goal:%'`)).toBeNull();

    await db.execute('DELETE FROM client_goals');
    await seedDemo(db);
    expect((await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM client_goals'))?.n).toBe(rows.length);
    db.close();
  });
});

describe('goals on an Arabic screen', () => {
  const english = i18nFor('en', 'latn');
  const arabic = i18nFor('ar', 'latn');
  afterEach(() => setActiveLanguage('en', 'latn'));

  it('opens a stored value as a figure that saves back unchanged', () => {
    setActiveLanguage('ar', 'latn');
    for (const units of ['kg', 'lb'] as const) {
      expect(parseValue('body_weight', valueText('body_weight', 88_000, units), units)).toBeGreaterThan(87_900);
    }
    expect(valueText('body_weight', 82_500, 'kg')).toBe('82.5');
    expect(valueText('circumference', 805, 'kg')).toBe('80.5');
    expect(valueText('body_fat', 1850, 'kg')).toBe('18.5');

    const stored = goal({ baselineValue: 88_000, targetValue: 82_500, title: 'Lose 5.5 kg' });
    expect(draftFromForm(formFromGoal(stored, 'kg'), 'c1', 'kg', arabic.t))
      .toMatchObject({ draft: { baselineValue: 88_000, targetValue: 82_500, title: 'خسارة 5.5 كغ' } });
  });

  it('says a title the app wrote in the language on screen, and leaves the trainer\'s own', () => {
    const stored = goal({ baselineValue: 88_000, targetValue: 80_000, title: 'Lose 8 kg' });
    expect(goalTitle(stored)).toBe('Lose 8 kg');
    // A message to the client, in theirs.
    expect(goalTitle(stored, 'ar')).toBe('خسارة 8 كغ');
    setActiveLanguage('ar', 'latn');
    expect(goalTitle(stored)).toBe('خسارة 8 كغ');
    expect(goalTitle(stored, 'en')).toBe('Lose 8 kg');
    expect(goalTitle({ ...stored, title: 'خسارة 8 كغ' }, 'en')).toBe('Lose 8 kg');
    expect(goalTitle({ ...stored, title: 'Wedding fit' })).toBe('Wedding fit');
    // Numbers that no longer match are the trainer's words too.
    expect(goalTitle({ ...stored, title: 'Lose 9 kg' })).toBe('Lose 9 kg');
    expect(formFromGoal({ ...stored, title: 'Wedding fit' }, 'kg')).toMatchObject({ title: 'Wedding fit', titleTouched: true });
    // And asking leaves the screen's language as it was.
    expect(activeLanguage().locale).toBe('ar');
  });

  it('shows it so in the nudges and before a session', async () => {
    const db = new MemoryDatabase();
    try {
      await db.execute(`INSERT INTO clients (id, full_name, status) VALUES ('c1', 'Morgan Hale', 'active')`);
      await saveGoal(db, {
        clientId: 'c1', kind: 'lose_weight', metric: 'body_weight',
        title: suggestTitle(english.t, { kind: 'lose_weight', metric: 'body_weight', baselineValue: 88_000, targetValue: 80_000 }, 'kg'),
        baselineValue: 88_000, targetValue: 80_000, startsOn: '2026-01-01', targetDate: '2026-02-01',
      });
      await db.execute(
        `INSERT INTO biometric_entries (id, client_id, measured_on, weight_grams) VALUES ('b1', 'c1', '2026-01-20', 79000)`);
      setActiveLanguage('ar', 'latn');
      expect((await sessionPrep(db, 'c1')).goal?.title).toBe('خسارة 8 كغ');
      const reached = (await nudges(db, undefined, new Date(2026, 0, 21))).find((n) => n.kind === 'goal_reached');
      expect(reached?.detail).toContain('خسارة 8 كغ');
    } finally {
      db.close();
    }
  });
});
