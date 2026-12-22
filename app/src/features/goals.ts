/**
 * Client goals: what each client is working towards, and how far along they are.
 *
 * A goal is a target on one measure — body weight, body fat, a lift's
 * estimated one-rep max, sessions a week, a circumference, a time over a
 * distance, or something the trainer names. Values are integers in the
 * measure's own unit, exactly as the server stores them (grams, basis points,
 * millimetres, seconds, sessions), and converted only in src/ui/format.ts.
 *
 * Progress is never stored. It is read from the weigh-ins, the lifting log and
 * attendance on the device every time it is drawn, so a goal card can never
 * disagree with the charts beside it. Only measures nothing else records (a
 * run time, a custom target) carry their latest value on the goal itself.
 *
 * A goal that has been reached is not marked achieved behind the trainer's
 * back: it becomes a nudge to celebrate, and the trainer marks it. Same rule
 * as progression suggestions — shown, never applied silently.
 */

import type { Database } from '@/db/types';
import { act } from './actions';
import { e1rm } from './insights';
import { TEMPLATES, type ProgramTemplate } from './library';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
// Minted here rather than in act(): the goal's id is the row's id on every
// device and on the server, while act() mints the operation's own id.
import { newId as newGoalId } from '@/lib/id';
import { speaking, type TKey } from '@/i18n';
import { activeLanguage } from '@/i18n/active';
import { LOCALES, type Locale } from '@/i18n/plural';
import { shipped } from '@/i18n/library';
import type { IconName } from '@/ui/icon';
import type { Hue } from '@/ui/theme';
import {
  bodyFat, centimetres, distance, duration, load, parseBodyFat, parseCentimetres, parseCount,
  parseDuration, parseLoad, parseNumber,
} from '@/ui/format';

export type GoalKind =
  | 'lose_weight' | 'gain_muscle' | 'get_stronger' | 'endurance' | 'mobility'
  | 'rehab' | 'general_health' | 'sport_performance' | 'custom';

export type GoalMetric =
  | 'body_weight' | 'body_fat' | 'lift_1rm' | 'sessions_per_week'
  | 'circumference' | 'distance_time' | 'custom';

export type GoalStatus = 'active' | 'achieved' | 'abandoned';
export type Direction = 'increase' | 'decrease';
export type Units = 'kg' | 'lb';

/** What the picker shows for each kind, and what it starts the form with. */
export interface KindInfo {
  kind: GoalKind;
  icon: IconName;
  hue: Hue;
  /** The measures that make sense for this kind, the usual one first. */
  metrics: GoalMetric[];
  /** Starter programmes that suit it, best first (keys into TEMPLATES). */
  templates: string[];
}

export const GOAL_KINDS: KindInfo[] = [
  { kind: 'lose_weight', icon: 'scale', hue: 'teal', metrics: ['body_weight', 'body_fat', 'circumference'], templates: ['metabolic', 'foundations'] },
  { kind: 'gain_muscle', icon: 'muscle', hue: 'orange', metrics: ['body_weight', 'circumference', 'lift_1rm'], templates: ['upper-lower', 'ppl', 'glutes'] },
  { kind: 'get_stronger', icon: 'strength', hue: 'tint', metrics: ['lift_1rm', 'sessions_per_week'], templates: ['strength-5x5', 'upper-lower'] },
  { kind: 'endurance', icon: 'run', hue: 'red', metrics: ['distance_time', 'sessions_per_week'], templates: ['engine', 'metabolic'] },
  { kind: 'mobility', icon: 'flexibility', hue: 'mint', metrics: ['sessions_per_week', 'custom'], templates: ['mobility'] },
  { kind: 'rehab', icon: 'bandage', hue: 'cyan', metrics: ['sessions_per_week', 'custom'], templates: ['return', 'mobility'] },
  { kind: 'general_health', icon: 'heart', hue: 'pink', metrics: ['sessions_per_week', 'body_weight', 'custom'], templates: ['foundations', 'engine'] },
  { kind: 'sport_performance', icon: 'bolt', hue: 'yellow', metrics: ['lift_1rm', 'distance_time', 'custom'], templates: ['power', 'strength-5x5'] },
  { kind: 'custom', icon: 'target', hue: 'indigo', metrics: ['custom', 'body_weight', 'body_fat', 'lift_1rm', 'sessions_per_week', 'circumference', 'distance_time'], templates: [] },
];

export function kindInfo(kind: string): KindInfo {
  return GOAL_KINDS.find((k) => k.kind === kind) ?? GOAL_KINDS[GOAL_KINDS.length - 1]!;
}

/** The circumference sites the measurement form offers, keyed as biometrics stores them. */
export const SITES = ['waist', 'hips', 'chest', 'arm', 'thigh'] as const;

/** A place as a person reads it: the app's own translated, the trainer's as they named it. */
export function siteLabel(site: string, t: (key: TKey) => string): string {
  return (SITES as readonly string[]).includes(site) ? t(`goals.sites.${site}` as TKey) : site.charAt(0).toUpperCase() + site.slice(1);
}

/**
 * Which way is better when nothing says otherwise — the server's rule
 * (internal/crm/goals.go defaultDirection), repeated so the device draws the
 * goal the same way before the server has answered.
 */
export function defaultDirection(kind: GoalKind, metric: GoalMetric): Direction {
  if (metric === 'body_fat' || metric === 'distance_time') return 'decrease';
  if ((metric === 'body_weight' || metric === 'circumference') && kind === 'lose_weight') return 'decrease';
  return 'increase';
}

/** With both ends known they decide; otherwise the stated or default direction. */
export function inferDirection(
  kind: GoalKind, metric: GoalMetric, baseline: number | null, target: number | null, stated?: Direction,
): Direction {
  if (metric === 'sessions_per_week') return 'increase';
  if (baseline !== null && target !== null && baseline !== target) return target > baseline ? 'increase' : 'decrease';
  return stated ?? defaultDirection(kind, metric);
}

/* ───────────────────────────── values ───────────────────────────── */

export interface ValueContext {
  units: Units;
  customUnit?: string;
}

/** A value in its metric's unit, as a person reads it. */
export function formatValue(metric: GoalMetric, value: number | null | undefined, ctx: ValueContext): string {
  if (value === null || value === undefined) return '—';
  switch (metric) {
    case 'body_weight':
    case 'lift_1rm': return load(value, ctx.units);
    case 'body_fat': return bodyFat(value);
    case 'circumference': return centimetres(value);
    case 'distance_time': return duration(value);
    case 'sessions_per_week': return `${Math.round(value * 10) / 10}`;
    case 'custom': return ctx.customUnit ? `${value} ${ctx.customUnit}` : `${value}`;
  }
}

/** What the trainer typed, as the integer the server stores — or null. */
export function parseValue(metric: GoalMetric, text: string, units: Units): number | null {
  switch (metric) {
    case 'body_weight':
    case 'lift_1rm': {
      const grams = parseLoad(text, units);
      return grams !== null && grams > 0 ? grams : null;
    }
    case 'body_fat': return parseBodyFat(text);
    case 'circumference': return parseCentimetres(text);
    case 'distance_time': return parseDuration(text);
    case 'sessions_per_week': {
      const n = parseCount(text);
      return n !== null && n >= 1 && n <= 14 ? n : null;
    }
    case 'custom': {
      const n = parseNumber(text);
      return n === null ? null : Math.round(n);
    }
  }
}

/** "82.5 kg", "82.5 كغ" or "18.5%" without its unit: a field holds only what parses back. */
const figure = (shown: string) => shown.replace(/[\s%].*$/, '');

/** The stored value back as editable text, for opening a goal to edit. */
export function valueText(metric: GoalMetric, value: number | null | undefined, units: Units): string {
  if (value === null || value === undefined) return '';
  switch (metric) {
    case 'body_weight':
    case 'lift_1rm': return figure(load(value, units));
    case 'body_fat': return figure(bodyFat(value));
    case 'circumference': return figure(centimetres(value));
    case 'distance_time': return duration(value);
    default: return String(value);
  }
}

/* ───────────────────────────── records ───────────────────────────── */

export interface Goal {
  id: string;
  clientId: string;
  kind: GoalKind;
  metric: GoalMetric;
  direction: Direction;
  title: string;
  exerciseId: string | null;
  exerciseName: string | null;
  site: string | null;
  distanceMetres: number | null;
  customUnit: string;
  baselineValue: number | null;
  targetValue: number | null;
  currentValue: number | null;
  currentOn: string | null;
  startsOn: string;
  targetDate: string | null;
  status: GoalStatus;
  achievedAt: string | null;
  notes: string;
}

const GOAL_SELECT = `
  SELECT g.id, g.client_id AS clientId, g.kind, g.metric, g.direction, g.title,
         g.exercise_id AS exerciseId, e.name AS exerciseName, g.site,
         g.distance_metres AS distanceMetres, coalesce(g.custom_unit, '') AS customUnit,
         g.baseline_value AS baselineValue, g.target_value AS targetValue,
         g.current_value AS currentValue, g.current_on AS currentOn,
         g.starts_on AS startsOn, g.target_date AS targetDate, g.status,
         g.achieved_at AS achievedAt, coalesce(g.notes, '') AS notes
    FROM client_goals g LEFT JOIN exercises e ON e.id = g.exercise_id`;

/** A client's goals: active first, nearest deadline first, then the record of the rest. */
export async function listGoals(db: Database, clientId: string): Promise<Goal[]> {
  return db.select<Goal>(
    `${GOAL_SELECT}
      WHERE g.client_id = ? AND g.deleted_at IS NULL
      ORDER BY (g.status = 'active') DESC, g.target_date IS NULL, g.target_date,
               coalesce(g.achieved_at, g.created_at) DESC, g.id`,
    [clientId],
  );
}

/** The active goal with the nearest deadline: the one to train for today. */
export async function currentGoal(db: Database, clientId: string): Promise<Goal | null> {
  return db.selectOne<Goal>(
    `${GOAL_SELECT}
      WHERE g.client_id = ? AND g.deleted_at IS NULL AND g.status = 'active'
      ORDER BY g.target_date IS NULL, g.target_date, g.created_at LIMIT 1`,
    [clientId],
  );
}

export async function goalById(db: Database, id: string): Promise<Goal | null> {
  return db.selectOne<Goal>(`${GOAL_SELECT} WHERE g.id = ? AND g.deleted_at IS NULL`, [id]);
}

/* ───────────────────────────── progress ───────────────────────────── */

export type Pace =
  /** The target has been crossed; time to celebrate and mark it achieved. */
  | 'reached'
  | 'on_track'
  | 'behind'
  /** Nothing measured yet, or no starting point to measure from. */
  | 'no_data'
  /** A goal with no number to reach: shown, but not measured. */
  | 'no_target'
  /** Achieved or abandoned: kept as a record. */
  | 'closed';

export interface Progress {
  baseline: number | null;
  current: number | null;
  currentOn: string | null;
  /** 0..1 along the way from baseline to target. */
  fraction: number | null;
  /** Where a straight line from start to deadline says it should be today. */
  expected: number | null;
  pace: Pace;
  daysLeft: number | null;
  /** Change per week so far, in the metric's unit (signed). */
  perWeek: number | null;
  /** Change per week still needed to make the deadline (signed). */
  neededPerWeek: number | null;
}

/**
 * How far behind the straight line a goal may fall before it reads as
 * behind. Bodies do not move in straight lines; a week of water weight
 * should not turn a card orange.
 */
export const PACE_TOLERANCE = 0.1;

const DAY_MS = 86_400_000;

function daysBetween(from: string, to: string): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / DAY_MS);
}

/**
 * Progress from a goal and the two numbers that matter: where the client
 * started and where they are now. Pure, so the arithmetic is tested alone.
 */
export function computeProgress(
  goal: Pick<Goal, 'direction' | 'metric' | 'targetValue' | 'startsOn' | 'targetDate' | 'status'>,
  baseline: number | null,
  current: number | null,
  currentOn: string | null,
  now: Date = new Date(),
): Progress {
  const today = localDay(now);
  const daysLeft = goal.targetDate ? daysBetween(today, goal.targetDate) : null;
  const base: Progress = {
    baseline, current, currentOn, fraction: null, expected: null,
    pace: 'no_data', daysLeft, perWeek: null, neededPerWeek: null,
  };
  const target = goal.targetValue;

  let expected: number | null = null;
  if (goal.targetDate) {
    const total = daysBetween(goal.startsOn, goal.targetDate);
    const elapsed = daysBetween(goal.startsOn, today);
    expected = total <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / total));
  }
  base.expected = expected;

  if (goal.status !== 'active') return { ...base, pace: 'closed' };
  if (target === null) return { ...base, pace: 'no_target' };
  if (current === null) return base;

  // Sessions a week is a rate already: there is no journey from a baseline,
  // only whether the client is training as often as they meant to.
  if (goal.metric === 'sessions_per_week') {
    const fraction = target > 0 ? Math.min(1, current / target) : null;
    return { ...base, fraction, pace: current >= target ? 'reached' : 'behind' };
  }

  const reached = goal.direction === 'decrease' ? current <= target : current >= target;
  if (baseline === null || baseline === target) {
    return { ...base, pace: reached ? 'reached' : 'no_data' };
  }

  const fraction = Math.min(1, Math.max(0, (current - baseline) / (target - baseline)));
  const weeksIn = Math.max(1, daysBetween(goal.startsOn, currentOn ?? today)) / 7;
  const perWeek = (current - baseline) / weeksIn;
  const neededPerWeek = daysLeft !== null && daysLeft > 0 && !reached ? (target - current) / (daysLeft / 7) : null;

  let pace: Pace;
  if (reached) pace = 'reached';
  else if (expected === null) pace = 'on_track';
  else pace = fraction + PACE_TOLERANCE >= expected ? 'on_track' : 'behind';

  return { ...base, fraction, pace, perWeek, neededPerWeek };
}

interface Reading { value: number; on: string }

/** The latest measurement of one kind, and the one the goal started from. */
async function measured(
  db: Database, clientId: string, startsOn: string, read: (row: BiometricRow) => number | null,
): Promise<{ baseline: Reading | null; current: Reading | null }> {
  const rows = await db.select<BiometricRow>(
    `SELECT measured_on AS on_, weight_grams AS weight, body_fat_bp AS fat, circumferences
       FROM biometric_entries
      WHERE client_id = ? AND deleted_at IS NULL
      ORDER BY measured_on, id`,
    [clientId],
  );
  const readings = rows
    .map((r) => ({ value: read(r), on: r.on_ }))
    .filter((r): r is Reading => r.value !== null);
  if (readings.length === 0) return { baseline: null, current: null };
  // The starting point is the last reading on or before the start, or the
  // first one after it when the goal was set before the first weigh-in.
  const before = readings.filter((r) => r.on <= startsOn);
  return {
    baseline: before.length ? before[before.length - 1]! : readings[0]!,
    current: readings[readings.length - 1]!,
  };
}

interface BiometricRow { on_: string; weight: number | null; fat: number | null; circumferences: string | null }

function siteValue(raw: string | null, site: string | null): number | null {
  if (!raw || !site) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const v = parsed[site];
    return typeof v === 'number' && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** The best estimated one-rep max on a lift, before the goal began and overall. */
async function lifted(
  db: Database, clientId: string, exerciseId: string, startsOn: string,
): Promise<{ baseline: Reading | null; current: Reading | null }> {
  const rows = await db.select<{ on_: string; reps: number; load: number }>(
    `SELECT w.performed_on AS on_, sl.reps, sl.load_grams AS load
       FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
      WHERE w.client_id = ? AND sl.exercise_id = ? AND w.deleted_at IS NULL
        AND sl.completed = 1 AND sl.is_warmup = 0
        AND sl.reps BETWEEN 1 AND 12 AND sl.load_grams > 0
      ORDER BY w.performed_on`,
    [clientId, exerciseId],
  );
  let baseline: Reading | null = null;
  let current: Reading | null = null;
  for (const r of rows) {
    const est = Math.round(e1rm(r.load, r.reps));
    if (r.on_ < startsOn && (!baseline || est > baseline.value)) baseline = { value: est, on: r.on_ };
    if (!current || est > current.value) current = { value: est, on: r.on_ };
  }
  return { baseline, current };
}

/**
 * Sessions a week, averaged over the last four weeks (or since the goal
 * began, if that is sooner, but never less than one week).
 *
 * A day counts once whether the client came to a booked session, logged a
 * workout, or both: it is how often they train, not how many rows they made.
 */
export async function sessionsPerWeek(
  db: Database, clientId: string, startsOn: string, now: Date = new Date(),
): Promise<number> {
  const today = localDay(now);
  const fourWeeksAgo = localDay(addLocalDays(now, -27));
  const from = startsOn > fourWeeksAgo ? startsOn : fourWeeksAgo;
  const days = new Set<string>();
  const attended = await db.select<{ startsAt: string }>(
    `SELECT s.starts_at AS startsAt FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE sa.client_id = ? AND sa.status = 'completed'`,
    [clientId],
  );
  for (const a of attended) days.add(localDay(new Date(a.startsAt)));
  const trained = await db.select<{ on_: string }>(
    `SELECT performed_on AS on_ FROM workout_sessions
      WHERE client_id = ? AND status = 'completed' AND deleted_at IS NULL`,
    [clientId],
  );
  for (const w of trained) days.add(w.on_);
  const inWindow = [...days].filter((d) => d >= from && d <= today).length;
  const weeks = Math.max(1, (daysBetween(from, today) + 1) / 7);
  return Math.round((inWindow / weeks) * 10) / 10;
}

/** A goal's progress, from what the device holds. */
export async function goalProgress(db: Database, goal: Goal, now: Date = new Date()): Promise<Progress> {
  let baseline: Reading | null = null;
  let current: Reading | null = null;

  switch (goal.metric) {
    case 'body_weight':
      ({ baseline, current } = await measured(db, goal.clientId, goal.startsOn, (r) => r.weight));
      break;
    case 'body_fat':
      ({ baseline, current } = await measured(db, goal.clientId, goal.startsOn, (r) => r.fat));
      break;
    case 'circumference':
      ({ baseline, current } = await measured(db, goal.clientId, goal.startsOn, (r) => siteValue(r.circumferences, goal.site)));
      break;
    case 'lift_1rm':
      if (goal.exerciseId) ({ baseline, current } = await lifted(db, goal.clientId, goal.exerciseId, goal.startsOn));
      break;
    case 'sessions_per_week':
      current = { value: await sessionsPerWeek(db, goal.clientId, goal.startsOn, now), on: localDay(now) };
      break;
    default:
      if (goal.currentValue !== null) current = { value: goal.currentValue, on: goal.currentOn ?? goal.startsOn };
  }

  // A starting point the trainer typed is the one that stands.
  const start = goal.baselineValue ?? baseline?.value ?? null;
  return computeProgress(goal, start, current?.value ?? null, current?.on ?? null, now);
}

export interface GoalWithProgress extends Goal {
  progress: Progress;
}

export async function goalsWithProgress(db: Database, clientId: string, now: Date = new Date()): Promise<GoalWithProgress[]> {
  const goals = await listGoals(db, clientId);
  return Promise.all(goals.map(async (g) => ({ ...g, progress: await goalProgress(db, g, now) })));
}

/** Every active goal in the practice, with its client's name, for the Today nudges. */
export async function activeGoals(db: Database, now: Date = new Date()): Promise<(GoalWithProgress & { clientName: string })[]> {
  const goals = await db.select<Goal & { clientName: string }>(
    `${GOAL_SELECT.replace('SELECT g.id,', 'SELECT c.full_name AS clientName, g.id,')}
       JOIN clients c ON c.id = g.client_id
      WHERE g.deleted_at IS NULL AND g.status = 'active' AND c.deleted_at IS NULL
        AND coalesce(c.status, 'active') NOT IN ('archived', 'paused')
      ORDER BY g.target_date IS NULL, g.target_date`,
  );
  return Promise.all(goals.map(async (g) => ({ ...g, progress: await goalProgress(db, g, now) })));
}

/** How many days ahead a deadline starts to need attention. */
export const DEADLINE_WINDOW_DAYS = 14;

/** Goals worth a word today: reached (celebrate), or near or past the deadline and behind. */
export async function goalAlerts(db: Database, now: Date = new Date()) {
  const goals = await activeGoals(db, now);
  const reached = goals.filter((g) => g.progress.pace === 'reached');
  const behind = goals.filter((g) =>
    g.progress.pace === 'behind' && g.progress.daysLeft !== null && g.progress.daysLeft <= DEADLINE_WINDOW_DAYS);
  return { reached, behind };
}

/* ───────────────────────────── writing ───────────────────────────── */

export interface GoalDraft {
  id?: string;
  clientId: string;
  kind: GoalKind;
  metric: GoalMetric;
  direction?: Direction;
  title: string;
  exerciseId?: string | null;
  site?: string | null;
  distanceMetres?: number | null;
  customUnit?: string;
  baselineValue?: number | null;
  targetValue?: number | null;
  currentValue?: number | null;
  currentOn?: string | null;
  startsOn?: string;
  targetDate?: string | null;
  notes?: string;
}

/** The goal.save document: the whole goal, as the server's upsert takes it. */
function document(id: string, d: GoalDraft, deleted = false): Record<string, unknown> {
  const baseline = d.baselineValue ?? null;
  const target = d.targetValue ?? null;
  const current = d.currentValue ?? null;
  return {
    id,
    client_id: d.clientId,
    kind: d.kind,
    metric: d.metric,
    direction: inferDirection(d.kind, d.metric, baseline, target, d.direction),
    title: d.title.trim(),
    exercise_id: d.metric === 'lift_1rm' ? d.exerciseId ?? null : null,
    site: d.metric === 'circumference' ? d.site ?? null : null,
    distance_metres: d.metric === 'distance_time' ? d.distanceMetres ?? null : null,
    custom_unit: d.metric === 'custom' ? (d.customUnit ?? '').trim() : '',
    baseline_value: baseline,
    target_value: target,
    current_value: current,
    current_on: current === null ? null : d.currentOn ?? localDay(),
    starts_on: d.startsOn ?? localDay(),
    target_date: d.targetDate ?? null,
    notes: d.notes ?? '',
    deleted,
  };
}

/**
 * Saves a goal — new or edited — offline.
 *
 * The whole goal goes to the server, last write wins (ADR 0004). Locally the
 * row is written at once, but an edit never touches the status: whether a goal
 * is achieved is its own operation, so editing on a device that has not yet
 * heard the goal was achieved cannot reopen it. Nor does it bring back a goal
 * already removed: removal is final here as on the server.
 */
export async function saveGoal(db: Database, draft: GoalDraft): Promise<string> {
  const goalId = draft.id ?? newGoalId();
  await act(db, 'goal.save', document(goalId, draft), async () => {
    const doc = document(goalId, draft);
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO client_goals
         (id, client_id, kind, metric, direction, title, exercise_id, site, distance_metres,
          custom_unit, baseline_value, target_value, current_value, current_on, starts_on,
          target_date, status, notes, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL)
       ON CONFLICT (id) DO UPDATE SET
         kind = excluded.kind, metric = excluded.metric, direction = excluded.direction,
         title = excluded.title, exercise_id = excluded.exercise_id, site = excluded.site,
         distance_metres = excluded.distance_metres, custom_unit = excluded.custom_unit,
         baseline_value = excluded.baseline_value, target_value = excluded.target_value,
         current_value = excluded.current_value, current_on = excluded.current_on,
         starts_on = excluded.starts_on, target_date = excluded.target_date,
         notes = excluded.notes, updated_at = excluded.updated_at`,
      [
        goalId, doc.client_id, doc.kind, doc.metric, doc.direction, doc.title, doc.exercise_id,
        doc.site, doc.distance_metres, doc.custom_unit, doc.baseline_value, doc.target_value,
        doc.current_value, doc.current_on, doc.starts_on, doc.target_date, doc.notes, now, now,
      ],
    );
  });
  return goalId;
}

/** Records the latest value of a measure nothing else records (a run time, a custom target). */
export async function recordGoalValue(db: Database, goal: Goal, value: number, on: Date = new Date()): Promise<void> {
  await saveGoal(db, { ...toDraft(goal), currentValue: value, currentOn: localDay(on) });
}

/** Marks a goal achieved (celebrate), abandoned, or active again. */
export async function setGoalStatus(db: Database, goalId: string, status: GoalStatus, on: Date = new Date()): Promise<void> {
  // The moment, not the day: a bare date is midnight UTC on the server, which
  // reads as the day before west of Greenwich and is not the day the trainer
  // saw. The device's own clock is what the local row shows, so the server
  // keeps the same instant.
  const achievedAt = status === 'achieved' ? on.toISOString() : null;
  await act(db, 'goal.status', { goal_id: goalId, status, achieved_at: achievedAt }, async () => {
    await db.execute(
      `UPDATE client_goals
          SET status = ?,
              achieved_at = CASE WHEN ? = 'achieved' THEN coalesce(achieved_at, ?) ELSE NULL END,
              updated_at = ?
        WHERE id = ?`,
      [status, status, on.toISOString(), new Date().toISOString(), goalId],
    );
  });
}

/** Removes a goal entered by mistake. Achieved and abandoned goals are kept as a record instead. */
export async function deleteGoal(db: Database, goal: Goal): Promise<void> {
  await act(db, 'goal.save', document(goal.id, toDraft(goal), true), async () => {
    await db.execute(`UPDATE client_goals SET deleted_at = ? WHERE id = ?`, [new Date().toISOString(), goal.id]);
  });
}

export function toDraft(goal: Goal): GoalDraft {
  return {
    id: goal.id, clientId: goal.clientId, kind: goal.kind, metric: goal.metric, direction: goal.direction,
    title: goal.title, exerciseId: goal.exerciseId, site: goal.site, distanceMetres: goal.distanceMetres,
    customUnit: goal.customUnit, baselineValue: goal.baselineValue, targetValue: goal.targetValue,
    currentValue: goal.currentValue, currentOn: goal.currentOn, startsOn: goal.startsOn,
    targetDate: goal.targetDate, notes: goal.notes,
  };
}

/* ───────────────────────────── titles ───────────────────────────── */

type Translate = (key: TKey, params?: Record<string, string | number>) => string;

/**
 * A sensible title from what the trainer filled in — "Lose 6 kg",
 * "Back Squat 100 kg", "5 km under 30:00" — so most goals need no typing.
 */
export function suggestTitle(
  t: Translate,
  d: Pick<GoalDraft, 'kind' | 'metric' | 'baselineValue' | 'targetValue' | 'site' | 'distanceMetres' | 'customUnit'> & {
    exerciseName?: string | null;
  },
  units: Units,
): string {
  const target = d.targetValue ?? null;
  const baseline = d.baselineValue ?? null;
  const ctx = { units, customUnit: d.customUnit };
  if (target === null) return t(`goals.kinds.${d.kind}.title` as TKey);
  switch (d.metric) {
    case 'body_weight':
      if (baseline !== null && baseline !== target) {
        return t(target < baseline ? 'goals.titles.loseWeight' : 'goals.titles.gainWeight', {
          amount: formatValue('body_weight', Math.abs(baseline - target), ctx),
        });
      }
      return t('goals.titles.reachWeight', { value: formatValue('body_weight', target, ctx) });
    case 'body_fat':
      return t('goals.titles.bodyFat', { value: formatValue('body_fat', target, ctx) });
    case 'lift_1rm':
      return t('goals.titles.lift', { lift: d.exerciseName ? shipped(d.exerciseName) : t('goals.metrics.lift_1rm'), value: formatValue('lift_1rm', target, ctx) });
    case 'sessions_per_week':
      return t('goals.titles.sessions', { count: target });
    case 'circumference':
      return t('goals.titles.circumference', { site: siteLabel(d.site ?? 'waist', t), value: formatValue('circumference', target, ctx) });
    case 'distance_time':
      return t('goals.titles.distanceTime', { distance: distance(d.distanceMetres ?? 0), time: duration(target) });
    case 'custom':
      return t('goals.titles.custom', { value: formatValue('custom', target, ctx) });
  }
}

/** What a title is made from, and the one stored. */
export type TitledGoal = Pick<Goal,
  'title' | 'kind' | 'metric' | 'baselineValue' | 'targetValue' | 'site' | 'distanceMetres' | 'customUnit' | 'exerciseName'>;

/**
 * The units a title was written in, when the app wrote it; null for a title
 * in the trainer's own words.
 *
 * The title is stored as text, so that every device and the client's report
 * show the same one. The app's own are told apart by writing them again: the
 * same goal in the same words, in either language and either unit.
 */
function wroteTitleIn(goal: TitledGoal): Units | null {
  for (const locale of LOCALES) {
    for (const units of ['kg', 'lb'] as const) {
      if (speaking(locale, ({ t }) => suggestTitle(t, goal, units)) === goal.title) return units;
    }
  }
  return null;
}

/**
 * A goal's title to show: one the app wrote is said in the language on screen
 * ("Lose 8 kg", "خسارة 8 كغ"), whichever it was saved in, and one the trainer
 * typed is left as typed. `locale` is for a message in the client's language.
 */
export function goalTitle(goal: TitledGoal, locale: Locale = activeLanguage().locale): string {
  const units = wroteTitleIn(goal);
  return units === null ? goal.title : speaking(locale, ({ t }) => suggestTitle(t, goal, units));
}

/* ─────────────────────────── programming ─────────────────────────── */

/** Starter programmes that suit a client's active goals, best first, each once. */
export function suggestedTemplates(kinds: GoalKind[]): ProgramTemplate[] {
  const keys = [...new Set(kinds.flatMap((k) => kindInfo(k).templates))];
  return keys.map((key) => TEMPLATES.find((t) => t.key === key)).filter((t): t is ProgramTemplate => !!t);
}

/* ───────────────────────────── the form ───────────────────────────── */

/**
 * The goal form as the trainer is filling it in: text as typed, turned into
 * integers only on save, so a half-typed "82." never becomes a goal.
 */
export interface GoalForm {
  kind: GoalKind;
  metric: GoalMetric;
  exerciseId: string | null;
  exerciseName: string | null;
  site: string;
  distanceText: string;
  customUnit: string;
  startText: string;
  targetText: string;
  latestText: string;
  startsOn: string;
  targetDate: string | null;
  title: string;
  /** Once the trainer types a title, it stops following the numbers. */
  titleTouched: boolean;
  notes: string;
}

export type FormError = 'target' | 'lift' | 'distance' | 'same' | 'title';

/** A fresh form for a kind, measured the usual way, due in twelve weeks. */
export function emptyForm(kind: GoalKind, now: Date = new Date()): GoalForm {
  const info = kindInfo(kind);
  return {
    kind, metric: info.metrics[0]!, exerciseId: null, exerciseName: null, site: 'waist',
    distanceText: '', customUnit: '', startText: '', targetText: '', latestText: '',
    startsOn: localDay(now), targetDate: localDay(addLocalDays(now, 12 * 7)),
    title: '', titleTouched: false, notes: '',
  };
}

export function formFromGoal(goal: Goal, units: Units): GoalForm {
  return {
    kind: goal.kind, metric: goal.metric, exerciseId: goal.exerciseId, exerciseName: goal.exerciseName,
    site: goal.site ?? 'waist',
    distanceText: goal.distanceMetres ? String(goal.distanceMetres / 1000) : '',
    customUnit: goal.customUnit,
    startText: valueText(goal.metric, goal.baselineValue, units),
    targetText: valueText(goal.metric, goal.targetValue, units),
    latestText: valueText(goal.metric, goal.currentValue, units),
    startsOn: goal.startsOn, targetDate: goal.targetDate,
    title: goalTitle(goal), titleTouched: wroteTitleIn(goal) === null, notes: goal.notes,
  };
}

/** Whether this measure has its latest result typed on the goal, rather than read from the log. */
export function isManual(metric: GoalMetric): boolean {
  return metric === 'distance_time' || metric === 'custom';
}

/** The form as a goal to save, or the first thing wrong with it. */
export function draftFromForm(
  form: GoalForm, clientId: string, units: Units, t: Translate, id?: string,
): { draft: GoalDraft } | { error: FormError } {
  const parse = (text: string) => (text.trim() === '' ? null : parseValue(form.metric, text, units));
  const target = parse(form.targetText);
  const baseline = form.metric === 'sessions_per_week' ? null : parse(form.startText);
  const latest = isManual(form.metric) ? parse(form.latestText) : null;

  if (form.targetText.trim() !== '' && target === null) return { error: 'target' };
  if (form.startText.trim() !== '' && baseline === null && form.metric !== 'sessions_per_week') return { error: 'target' };
  if (target === null && form.metric !== 'custom') return { error: 'target' };
  if (form.metric === 'lift_1rm' && !form.exerciseId) return { error: 'lift' };
  const distanceMetres = form.metric === 'distance_time'
    ? (() => { const n = parseNumber(form.distanceText); return n !== null && n > 0 ? Math.round(n * 1000) : null; })()
    : null;
  if (form.metric === 'distance_time' && distanceMetres === null) return { error: 'distance' };
  if (baseline !== null && target !== null && baseline === target) return { error: 'same' };

  const title = form.titleTouched
    ? form.title.trim()
    : suggestTitle(t, {
      kind: form.kind, metric: form.metric, baselineValue: baseline, targetValue: target,
      site: form.site, distanceMetres, customUnit: form.customUnit, exerciseName: form.exerciseName,
    }, units);
  if (title === '') return { error: 'title' };

  return {
    draft: {
      id, clientId, kind: form.kind, metric: form.metric, title,
      exerciseId: form.exerciseId, site: form.site, distanceMetres, customUnit: form.customUnit,
      baselineValue: baseline, targetValue: target,
      currentValue: latest, currentOn: latest === null ? null : localDay(),
      startsOn: form.startsOn, targetDate: form.targetDate, notes: form.notes.trim(),
    },
  };
}

/** The big lifts a strength goal is usually about, offered first when nothing is logged yet. */
const BIG_LIFTS = ['Back Squat', 'Bench Press', 'Conventional Deadlift', 'Overhead Press', 'Hip Thrust', 'Pull-Up', 'Front Squat'];

/**
 * Lifts to offer a strength goal: what this client has actually logged, most
 * trained first, then the big lifts from the library.
 */
export async function liftOptions(db: Database, clientId: string | null, limit = 10): Promise<{ id: string; name: string }[]> {
  const logged = clientId
    ? await db.select<{ id: string; name: string }>(
      `SELECT e.id, e.name FROM set_logs sl
         JOIN workout_sessions w ON w.id = sl.workout_session_id
         JOIN exercises e ON e.id = sl.exercise_id
        WHERE w.client_id = ? AND sl.completed = 1 AND sl.is_warmup = 0 AND sl.load_grams > 0
        GROUP BY e.id, e.name ORDER BY count(DISTINCT w.id) DESC, e.name LIMIT ?`,
      [clientId, limit],
    )
    : [];
  const library = await db.select<{ id: string; name: string }>(
    `SELECT id, name FROM exercises WHERE archived_at IS NULL AND name IN (${BIG_LIFTS.map(() => '?').join(', ')})`,
    BIG_LIFTS,
  );
  library.sort((a, b) => BIG_LIFTS.indexOf(a.name) - BIG_LIFTS.indexOf(b.name));
  const seen = new Set(logged.map((l) => l.id));
  return [...logged, ...library.filter((l) => !seen.has(l.id))].slice(0, limit);
}

/** Measures that cannot be saved without a detail: the lift, the site, the distance. */
const NEEDS_DETAIL: GoalMetric[] = ['lift_1rm', 'circumference', 'distance_time'];

/**
 * A goal from one tap: the kind, measured the usual way, with no numbers yet.
 *
 * The set-up wizard asks only what a new client wants; the target comes later,
 * on their profile, where the card asks for it. A wizard draft saved before
 * goals were records holds the trainer's own words instead of a kind, and
 * those become a goal of their own, titled as written.
 */
export function quickGoal(kindOrWords: string, t: Translate, today: Date = new Date()): Omit<GoalDraft, 'clientId'> | null {
  const text = kindOrWords.trim();
  if (text === '') return null;
  const known = GOAL_KINDS.find((k) => k.kind === text);
  const kind: GoalKind = known ? known.kind : 'custom';
  // Measured the usual way, unless that way needs a detail one tap cannot
  // give (a lift, a site, a distance): the server refuses such a goal, so a
  // strength or endurance client starts on sessions a week until the trainer
  // sets the lift or the run on their profile.
  const metric: GoalMetric = known
    ? known.metrics.find((m) => !NEEDS_DETAIL.includes(m)) ?? 'custom'
    : 'custom';
  return {
    kind, metric,
    title: known ? t(`goals.kinds.${kind}.title` as TKey) : text.slice(0, 200),
    startsOn: localDay(today),
    targetDate: null,
  };
}
