/**
 * Pages a client can open without an account: the recap of a workout, and
 * their month.
 *
 * The server builds the page that is sent, because only it can mint the link.
 * What is here builds the same page from the device, so the trainer sees what
 * they are about to send before it exists, with or without signal, and so a
 * recap can still go out as a plain message when there is none.
 *
 * Two builders are two chances to disagree, so both are tested against one
 * file of a client's history and the pages it must produce:
 * internal/shares/testdata/scenario.json.
 */

import type { ApiClient } from '@/api/client';
import type { Schema } from '@/api/conformance';
import type { Database } from '@/db/types';
import type { I18n, TKey } from '@/i18n';
import { shipped } from '@/i18n/library';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { counts } from '@/sync/outbox';
import { load, unitLabel, withSign } from '@/ui/format';
import { formatValue, goalTitle, listGoals, sessionsPerWeek, siteLabel, SITES, type Goal, type GoalMetric, type Units } from './goals';
import { e1rm } from './insights';
import { practiceProfile } from './settings';

export type Recap = Schema<'WorkoutRecap'>;
export type Report = Schema<'ProgressReport'>;
export type PersonalRecord = Schema<'PersonalRecord'>;
export type ReportGoal = Schema<'ReportGoal'>;
export type ReportMeasurement = Schema<'ReportMeasurement'>;
export type ShareLink = Schema<'ShareLink'>;
export type NewShareLink = Schema<'NewShareLink'>;

export const MAX_MESSAGE = 2000;

/* ───────────────────────────── the client ───────────────────────────── */

/** Given names that are only half a name: "Abdul Rahman" is not called Abdul. */
const NAME_PREFIXES = new Set(['abd', 'abdul', 'abdel', 'abdal', 'abu', 'umm', 'عبد', 'أبو', 'ابو', 'أم', 'ام']);

/** How a page and its message address the client. The surname stays off both. */
export function firstName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1 && NAME_PREFIXES.has(parts[0]!.toLowerCase())) return `${parts[0]} ${parts[1]}`;
  return parts[0] ?? '';
}

async function heading(db: Database, clientId: string, message: string, units: Units) {
  const client = await db.selectOne<{ name: string }>('SELECT full_name AS name FROM clients WHERE id = ?', [clientId]);
  return {
    business_name: (await practiceProfile(db))?.businessName ?? '',
    client_first_name: firstName(client?.name ?? ''),
    message: message.trim(),
    units,
  };
}

/* ───────────────────────────── records ───────────────────────────── */

interface Lift { exerciseId: string; name: string; workoutId: string; on: string; reps: number; load: number }

/** Every set that can hold a record, up to and including a day, in the order done. */
async function lifts(db: Database, clientId: string, until: string): Promise<Lift[]> {
  return db.select<Lift>(
    `SELECT sl.exercise_id AS exerciseId, coalesce(e.name, '') AS name, w.id AS workoutId,
            w.performed_on AS "on", sl.reps, sl.load_grams AS load
       FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
       LEFT JOIN exercises e ON e.id = sl.exercise_id
      WHERE w.client_id = ? AND w.deleted_at IS NULL AND w.performed_on <= ?
        AND sl.completed = 1 AND sl.is_warmup = 0 AND sl.reps BETWEEN 1 AND 12 AND sl.load_grams > 0
      ORDER BY w.performed_on, w.id, sl.id`,
    [clientId, until],
  );
}

const estimate = (l: Lift) => Math.round(e1rm(l.load, l.reps));

/**
 * The lifts whose best set in `now` beats everything in `before`. A lift with
 * no history is not a record: there was nothing to beat.
 */
function recordsAmong(before: Lift[], now: Lift[]): PersonalRecord[] {
  const previous = new Map<string, number>();
  for (const l of before) previous.set(l.exerciseId, Math.max(previous.get(l.exerciseId) ?? 0, estimate(l)));
  const best = new Map<string, Lift>();
  for (const l of now) {
    const top = best.get(l.exerciseId);
    if (!top || estimate(l) > estimate(top)) best.set(l.exerciseId, l);
  }
  return [...best.values()].flatMap((l) => {
    const prev = previous.get(l.exerciseId);
    // More than a gram, so rounding a load entered in pounds is not a win.
    if (prev === undefined || estimate(l) <= prev + 1) return [];
    return [{ exercise: l.name, load_grams: l.load, reps: l.reps, e1rm_grams: estimate(l), previous_e1rm_grams: prev }];
  });
}

/** Records set in one workout, against everything the client did before it. */
export async function workoutRecords(db: Database, workoutId: string): Promise<PersonalRecord[]> {
  const w = await db.selectOne<{ clientId: string; on: string }>(
    'SELECT client_id AS clientId, performed_on AS "on" FROM workout_sessions WHERE id = ?', [workoutId],
  );
  if (!w) return [];
  const all = await lifts(db, w.clientId, w.on);
  return recordsAmong(
    // Earlier that day counts too; later that day does not.
    all.filter((l) => l.workoutId !== workoutId && (l.on < w.on || l.workoutId < workoutId)),
    all.filter((l) => l.workoutId === workoutId),
  );
}

/* ───────────────────────────── the recap ───────────────────────────── */

export interface RecapOptions {
  message: string;
  /** Puts the trainer's own notes on the page. Off unless asked for. */
  includeNotes: boolean;
  minutes: number | null;
  units: Units;
}

/** The recap the server would send for this workout, or null if it is not here. */
export async function workoutRecap(db: Database, workoutId: string, o: RecapOptions): Promise<Recap | null> {
  const w = await db.selectOne<{ clientId: string; on: string }>(
    'SELECT client_id AS clientId, performed_on AS "on" FROM workout_sessions WHERE id = ? AND deleted_at IS NULL', [workoutId],
  );
  if (!w) return null;
  const sets = await db.select<{ exerciseId: string; name: string; reps: number | null; load: number | null; note: string }>(
    `SELECT sl.exercise_id AS exerciseId, coalesce(e.name, '') AS name, sl.reps, sl.load_grams AS load,
            coalesce(sl.notes, '') AS note
       FROM set_logs sl LEFT JOIN exercises e ON e.id = sl.exercise_id
      WHERE sl.workout_session_id = ? AND sl.completed = 1 AND sl.is_warmup = 0
      ORDER BY min(sl.id) OVER (PARTITION BY sl.exercise_id), sl.set_index`,
    [workoutId],
  );
  const notes = o.includeNotes
    ? await db.select<{ exerciseId: string; notes: string }>(
      `SELECT exercise_id AS exerciseId, notes FROM workout_exercises
        WHERE workout_session_id = ? AND notes <> '' ORDER BY id`, [workoutId])
    : [];

  const exercises = new Map<string, Recap['exercises'][number]>();
  let volume = 0;
  for (const s of sets) {
    let e = exercises.get(s.exerciseId);
    if (!e) {
      e = {
        name: s.name, sets: [],
        note: notes.filter((n) => n.exerciseId === s.exerciseId).map((n) => n.notes).join('\n'),
      };
      exercises.set(s.exerciseId, e);
    }
    e.sets.push({ reps: s.reps, load_grams: s.load, note: o.includeNotes ? s.note : '' });
    volume += (s.reps ?? 0) * (s.load ?? 0);
  }
  return {
    ...(await heading(db, w.clientId, o.message, o.units)),
    performed_on: w.on,
    duration_minutes: o.minutes,
    sets: sets.length,
    volume_grams: volume,
    exercises: [...exercises.values()],
    records: await workoutRecords(db, workoutId),
  };
}

/* ───────────────────────────── the report ───────────────────────────── */

export interface ReportOptions {
  /** Any day in the month. */
  month: string;
  message: string;
  /** Also decides goals about weight, body fat and circumferences, which say the same thing. */
  includeMeasurements: boolean;
  units: Units;
}

interface Reading { on: string; weight: number | null; fat: number | null; sites: Record<string, unknown> }

const BODY: readonly GoalMetric[] = ['body_weight', 'body_fat', 'circumference'];

function valueOf(r: Reading, metric: GoalMetric, site: string | null): number | null {
  if (metric === 'body_weight') return r.weight;
  if (metric === 'body_fat') return r.fat;
  const mm = site ? r.sites[site] : null;
  return typeof mm === 'number' && mm > 0 ? mm : null;
}

/**
 * A client's month as the server would report it.
 *
 * Every figure is as it stood at the end of the month: October's report sent
 * in December must not show November's weigh-in as October's result.
 */
export async function progressReport(db: Database, clientId: string, o: ReportOptions, now: Date = new Date()): Promise<Report> {
  const first = parseDay(o.month);
  const from = localDay(new Date(first.getFullYear(), first.getMonth(), 1));
  const lastDay = localDay(new Date(first.getFullYear(), first.getMonth() + 1, 0));
  const today = localDay(now);
  const complete = lastDay < today;
  const to = complete ? lastDay : today;
  const inMonth = (day: string) => day >= from && day <= to;

  const attendance = (await db.select<{ at: string; status: string }>(
    `SELECT s.starts_at AS at, sa.status FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE sa.client_id = ? AND sa.status IN ('completed', 'no_show', 'late_cancel')`, [clientId],
  )).filter((a) => inMonth(localDay(new Date(a.at))));

  const training = await db.selectOne<{ workouts: number; sets: number; volume: number }>(
    `SELECT count(DISTINCT w.id) AS workouts, count(sl.id) AS sets, coalesce(sum(sl.reps * sl.load_grams), 0) AS volume
       FROM workout_sessions w
       LEFT JOIN set_logs sl ON sl.workout_session_id = w.id AND sl.completed = 1 AND sl.is_warmup = 0
      WHERE w.client_id = ? AND w.deleted_at IS NULL AND w.status = 'completed' AND w.performed_on BETWEEN ? AND ?`,
    [clientId, from, to],
  );

  const lifted = await lifts(db, clientId, to);
  const readings = (await db.select<{ on: string; weight: number | null; fat: number | null; sites: string | null }>(
    `SELECT measured_on AS "on", weight_grams AS weight, body_fat_bp AS fat, circumferences AS sites
       FROM biometric_entries WHERE client_id = ? AND deleted_at IS NULL AND measured_on <= ?
      ORDER BY measured_on, id`, [clientId, to],
  )).map((r) => ({ ...r, sites: parseSites(r.sites) }));

  const goals = (await listGoals(db, clientId))
    .filter((g) => g.status !== 'abandoned' && g.startsOn <= to)
    // Coming back from an injury is medical, whatever the goal is called.
    .filter((g) => g.kind !== 'rehab')
    // One achieved before the month belongs to an earlier report.
    .filter((g) => !g.achievedAt || localDay(new Date(g.achievedAt)) >= from)
    .filter((g) => o.includeMeasurements || !BODY.includes(g.metric))
    .sort((a, b) => (a.startsOn === b.startsOn ? (a.id < b.id ? -1 : 1) : a.startsOn < b.startsOn ? -1 : 1));

  return {
    ...(await heading(db, clientId, o.message, o.units)),
    from, to, complete,
    attendance: { attended: attendance.filter((a) => a.status === 'completed').length, counted: attendance.length },
    training: { workouts: training?.workouts ?? 0, sets: training?.sets ?? 0, volume_grams: training?.volume ?? 0 },
    records: recordsAmong(lifted.filter((l) => l.on < from), lifted.filter((l) => l.on >= from)),
    goals: await Promise.all(goals.map((g) => standing(db, g, readings, lifted, to))),
    measurements: o.includeMeasurements ? measurements(readings, from) : [],
  };
}

function parseSites(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    return (JSON.parse(raw) ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** How each measure moved; one with no reading in the month has nothing new to say. */
function measurements(readings: Reading[], from: string): ReportMeasurement[] {
  const standard: readonly string[] = SITES;
  const own = [...new Set(readings.flatMap((r) => Object.keys(r.sites)))].filter((s) => !standard.includes(s)).sort();
  const measures: [ReportMeasurement['metric'], string | null][] = [
    ['body_weight', null], ['body_fat', null],
    // The app's five in their order, then the trainer's own by name.
    ...[...SITES, ...own].map((s) => ['circumference', s] as ['circumference', string]),
  ];
  return measures.flatMap(([metric, site]) => {
    const seen = readings.filter((r) => valueOf(r, metric, site) !== null);
    const end = seen.at(-1);
    if (!end || end.on < from) return [];
    const start = seen.filter((r) => r.on < from).at(-1) ?? seen[0]!;
    const moved = start !== end;
    return [{
      metric, site,
      from: moved ? valueOf(start, metric, site) : null, from_on: moved ? start.on : null,
      to: valueOf(end, metric, site)!, to_on: end.on,
    }];
  });
}

/** A goal measured at the end of the month, by the goal card's own rules. */
async function standing(db: Database, g: Goal, readings: Reading[], lifted: Lift[], to: string): Promise<ReportGoal> {
  let start: number | null = null;
  let current: number | null = null;
  if (BODY.includes(g.metric)) {
    const seen = readings.filter((r) => valueOf(r, g.metric, g.site) !== null);
    const first = seen.filter((r) => r.on <= g.startsOn).at(-1) ?? seen[0];
    start = first ? valueOf(first, g.metric, g.site) : null;
    current = seen.length ? valueOf(seen.at(-1)!, g.metric, g.site) : null;
  } else if (g.metric === 'lift_1rm') {
    const best = (sets: Lift[]) => (sets.length ? Math.max(...sets.map(estimate)) : null);
    const own = lifted.filter((l) => l.exerciseId === g.exerciseId);
    start = best(own.filter((l) => l.on < g.startsOn));
    current = best(own);
  } else if (g.metric === 'sessions_per_week') {
    current = await sessionsPerWeek(db, g.clientId, g.startsOn, parseDay(to));
  } else if (g.currentValue !== null && (!g.currentOn || g.currentOn <= to)) {
    // Only the latest typed result is kept, so one typed after the month says
    // nothing about where the goal stood then.
    current = g.currentValue;
  }
  // A starting point the trainer typed is the one that stands.
  start = g.baselineValue ?? start;
  const achievedOn = g.achievedAt ? localDay(new Date(g.achievedAt)) : null;
  const achieved = achievedOn !== null && achievedOn <= to ? achievedOn : null;
  return {
    title: goalTitle(g), metric: g.metric, exercise: g.metric === 'lift_1rm' ? g.exerciseName : null, site: g.site,
    distance_metres: g.distanceMetres, custom_unit: g.customUnit,
    start, current, target: g.targetValue, percent: percent(g, start, current, achieved !== null),
    target_date: g.targetDate, achieved_on: achieved,
  };
}

/** How much of the way a goal has come, rounded down so only a goal that is there says 100. */
function percent(g: Goal, start: number | null, current: number | null, achieved: boolean): number | null {
  const target = g.targetValue;
  if (achieved) return 100;
  if (current === null || target === null) return null;
  if (g.direction === 'decrease' ? current <= target : current >= target) return 100;
  let way: number;
  if (g.metric === 'sessions_per_week') way = (100 * Math.round(current * 10)) / (target * 10);
  else if (start === null || start === target) return null;
  else way = (100 * (current - start)) / (target - start);
  return Math.min(99, Math.max(0, Math.trunc(way)));
}

/** Whether a report would say nothing, which the server refuses to send. */
export function isEmptyReport(r: Report): boolean {
  return r.attendance.counted === 0 && r.training.workouts === 0
    && r.records.length === 0 && r.goals.length === 0 && r.measurements.length === 0;
}

/**
 * The month to offer first. In the first week of a month the one worth
 * reporting is the one that just ended.
 */
export function defaultReportMonth(now: Date = new Date()): string {
  const back = now.getDate() <= 7 ? 1 : 0;
  return localDay(new Date(now.getFullYear(), now.getMonth() - back, 1));
}

/** The first of the month `by` months from another. */
export function stepMonth(month: string, by: number): string {
  const d = parseDay(month);
  return localDay(new Date(d.getFullYear(), d.getMonth() + by, 1));
}

/* ───────────────────────────── the server ───────────────────────────── */

/**
 * What this device holds that the server does not have, after a sync.
 *
 * The server builds the page from its own copy, so while there is anything
 * here the page could differ from the preview: a set still waiting to go up,
 * or one the server refused, which the preview shows and the page would not.
 */
export async function heldBack(db: Database): Promise<'waiting' | 'refused' | null> {
  const { pending, failed } = await counts(db);
  if (failed > 0) return 'refused';
  return pending > 0 ? 'waiting' : null;
}

export function shareRecap(api: ApiClient, workoutId: string, o: RecapOptions): Promise<NewShareLink> {
  return api.post<NewShareLink>(`/v1/workouts/${workoutId}/share`, {
    message: o.message.trim(), include_notes: o.includeNotes, duration_minutes: o.minutes, units: o.units,
  });
}

export function shareReport(api: ApiClient, clientId: string, o: ReportOptions): Promise<NewShareLink> {
  return api.post<NewShareLink>(`/v1/clients/${clientId}/progress-report/share`, {
    month: o.month, message: o.message.trim(), include_measurements: o.includeMeasurements, units: o.units,
  });
}

/** A client's links that still open. Asked for each time: another device may have closed one. */
export async function shareLinks(api: ApiClient, clientId: string): Promise<ShareLink[]> {
  return (await api.get<{ share_links: ShareLink[] }>(`/v1/clients/${clientId}/share-links`)).share_links;
}

export async function revokeShareLink(api: ApiClient, id: string): Promise<void> {
  await api.delete(`/v1/share-links/${id}`);
}

/** Example links for the demo, which has no server to have made any. */
export async function demoShareLinks(db: Database, clientId: string, now: Date = new Date()): Promise<ShareLink[]> {
  const workout = await db.selectOne<{ id: string; on: string }>(
    `SELECT id, performed_on AS "on" FROM workout_sessions WHERE client_id = ? AND status = 'completed'
      ORDER BY performed_on DESC, id DESC LIMIT 1`, [clientId],
  );
  if (!workout) return [];
  const link = (id: string, kind: ShareLink['kind'], day: string, workoutId: string | null, lasts: number): ShareLink => ({
    id, kind, client_id: clientId, workout_id: workoutId, day,
    created_at: now.toISOString(), expires_at: addLocalDays(now, lasts).toISOString(),
  });
  return [
    link('demo-recap', 'workout', workout.on, workout.id, 90),
    link('demo-report', 'progress_report', stepMonth(localDay(now), -1), null, 365),
  ];
}

/* ───────────────────────────── in words ───────────────────────────── */

type Words = Pick<I18n, 't' | 'number' | 'date'>;

/** A total to the whole unit: nobody compares tonnes by the gram. */
export function volumeText(grams: number, units: Units, { number }: Pick<I18n, 'number'>): string {
  return `${number(Math.round(grams / (units === 'kg' ? 1000 : 453.59237)))} ${unitLabel(units)}`;
}

/** "100 kg × 5", or "12 reps" for a bodyweight set. */
export function setText(set: { reps: number | null; load_grams: number | null }, units: Units, { t }: Pick<I18n, 't'>): string {
  if (!set.load_grams) return set.reps === null ? t('shares.setDone') : t('shares.reps', { count: set.reps });
  return set.reps === null ? load(set.load_grams, units) : `${load(set.load_grams, units)} × ${set.reps}`;
}

/** A goal's figures on one line: where it is, where it started, where it is going. */
export function goalLine(g: ReportGoal, units: Units, { t, date }: Words): string {
  const value = (v: number) => formatValue(g.metric, v, { units, customUnit: g.custom_unit });
  return [
    g.current === null ? t('shares.notMeasured') : t('shares.now', { value: value(g.current) }),
    g.start === null ? null : t('shares.startedAt', { value: value(g.start) }),
    g.target === null ? null : t('shares.target', { value: value(g.target) }),
    g.achieved_on ? t('shares.achievedOn', { date: date(g.achieved_on, 'short') })
      : g.target_date ? t('shares.by', { date: date(g.target_date, 'short') }) : null,
  ].filter(Boolean).join(' · ');
}

export function measureName(m: Pick<ReportMeasurement, 'metric' | 'site'>, { t }: Pick<I18n, 't'>): string {
  return m.metric === 'circumference' ? siteLabel(m.site ?? '', t) : t(`goals.metrics.${m.metric}` as TKey);
}

/** The signed change of a measure, or null when there is only one reading. */
export function measureChange(m: ReportMeasurement, units: Units, { t }: Pick<I18n, 't'>): string | null {
  if (m.from === null) return null;
  const d = m.to - m.from;
  if (d === 0) return t('shares.noChange');
  return withSign(d, formatValue(m.metric, Math.abs(d), { units }));
}

/** The whole recap as a message, for when there is no signal to make a link. */
export function recapText(r: Recap, words: Words): string {
  const { t, date } = words;
  const blocks = [
    t('shares.recapGreeting', { name: r.client_first_name, date: date(r.performed_on, 'medium') }),
    r.message,
    r.exercises.map((e) => [
      `• ${shipped(e.name)}: ${e.sets.map((s) => setText(s, r.units, words)).join(t('common.listSeparator'))}`,
      ...[e.note, ...e.sets.map((s) => s.note)].filter(Boolean).map((n) => `  ${n}`),
    ].join('\n')).join('\n'),
    [
      t('shares.sets', { count: r.sets }),
      r.volume_grams > 0 ? t('shares.lifted', { total: volumeText(r.volume_grams, r.units, words) }) : null,
    ].filter(Boolean).join(' · '),
    r.records.length ? t('shares.recordsLine', { lifts: r.records.map((x) => shipped(x.exercise)).join(t('common.listSeparator')) }) : '',
  ];
  return blocks.filter(Boolean).join('\n\n');
}
