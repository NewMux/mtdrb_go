/**
 * What the numbers say: nudges for today, the week at a glance, a client's
 * progress, and the business over time.
 *
 * All of it is read from the device. Figures that only the ledger can answer
 * honestly — revenue *recognised* — still come from the server when it is
 * reachable (see the Business tab); what is here is either a count of things
 * the device holds in full (sessions, sets, measurements) or money the trainer
 * has recorded receiving, which is labelled as collected, never as earned.
 */

import { lowBalanceThreshold } from './settings';
import type { Database } from '@/db/types';
import { currentI18n } from '@/i18n';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { dateText, money } from '@/ui/format';
import { goalAlerts, goalTitle } from './goals';
import { atRisk, type Risk } from './retention';
import { lowBalanceClients, PAID_MINOR, STANDING_PAYMENT, type LowBalanceClient } from './queries';

/* ─────────────────────────────── today ─────────────────────────────── */

export interface Nudge {
  key: string;
  kind: 'renew' | 'overdue' | 'inactive' | 'unmarked' | 'clearance' | 'goal_reached' | 'goal_behind' | 'draft' | 'falling' | 'expiring';
  title: string;
  detail: string;
  clientId?: string;
  /** The one invoice it is about, when there is just one. */
  invoiceId?: string;
  count?: number;
}

/**
 * The short list of things worth doing something about today.
 *
 * Each nudge is one tap from its fix. Ordered by money first — an unmarked
 * session is revenue not yet recognised, an overdue invoice is money not yet
 * collected — then by relationships.
 */
export async function nudges(db: Database, threshold?: number, now = new Date()): Promise<Nudge[]> {
  const out: Nudge[] = [];
  const { t } = currentI18n();

  const unmarked = await db.selectOne<{ n: number }>(
    `SELECT count(*) AS n FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE sa.status = 'scheduled' AND coalesce(s.status, '') != 'cancelled'
        AND s.ends_at < ? AND s.starts_at >= ?`,
    [now.toISOString(), new Date(now.getTime() - 7 * 86_400_000).toISOString()],
  );
  if ((unmarked?.n ?? 0) > 0) {
    out.push({
      key: 'unmarked', kind: 'unmarked', count: unmarked!.n,
      title: t('nudges.unmarked', { count: unmarked!.n }),
      detail: t('nudges.unmarkedBody'),
    });
  }

  const overdue = await db.selectOne<{ n: number; total: number; currency: string | null }>(
    `SELECT count(*) AS n,
            coalesce(sum(i.total_minor - ${PAID_MINOR}), 0) AS total,
            max(i.currency) AS currency
       FROM invoices i
      WHERE i.deleted_at IS NULL AND i.status IN ('issued','partially_paid') AND i.due_date < ?`,
    [localDay(now)],
  );
  if ((overdue?.n ?? 0) > 0) {
    out.push({
      key: 'overdue', kind: 'overdue', count: overdue!.n,
      title: t('nudges.overdue', { count: overdue!.n }),
      detail: t('nudges.overdueBody', { amount: money(overdue!.total, overdue!.currency ?? '') }),
    });
  }

  // Drafts: a sale that dropped before it was issued, or one a repeating
  // invoice made for the trainer to check. Neither client has an invoice yet,
  // and nothing else on this screen would say so.
  const drafts = await db.select<{ id: string; clientName: string; total: number; currency: string; repeats: number }>(
    `SELECT i.id, coalesce(c.full_name, '') AS clientName, i.total_minor AS total, coalesce(i.currency, '') AS currency,
            i.recurring_invoice_id IS NOT NULL AS repeats
       FROM invoices i LEFT JOIN clients c ON c.id = i.client_id
      WHERE i.deleted_at IS NULL AND i.status = 'draft' ORDER BY i.created_at DESC, i.id`,
  );
  const ready = drafts.filter((d) => d.repeats);
  const unfinished = drafts.filter((d) => !d.repeats);
  if (ready.length === 1) {
    const d = ready[0]!;
    out.push({
      key: `draft-${d.id}`, kind: 'draft', invoiceId: d.id, count: 1,
      title: t('nudges.ready', { name: d.clientName }), detail: t('nudges.readyBody', { amount: money(d.total, d.currency) }),
    });
  } else if (ready.length > 1) {
    out.push({
      key: 'drafts-ready', kind: 'draft', count: ready.length,
      title: t('nudges.readyMany', { count: ready.length }), detail: t('nudges.readyManyBody'),
    });
  }
  if (unfinished.length === 1) {
    const d = unfinished[0]!;
    out.push({
      key: `draft-${d.id}`, kind: 'draft', invoiceId: d.id, count: 1,
      title: t('nudges.draft', { name: d.clientName }),
      detail: t('nudges.draftBody', { amount: money(d.total, d.currency) }),
    });
  } else if (unfinished.length > 1) {
    out.push({
      key: 'drafts', kind: 'draft', count: unfinished.length,
      title: t('nudges.drafts', { count: unfinished.length }), detail: t('nudges.draftsBody'),
    });
  }

  const low: LowBalanceClient[] = await lowBalanceClients(db, threshold ?? await lowBalanceThreshold(db));
  for (const c of low.slice(0, 3)) {
    out.push({
      key: `renew-${c.id}`, kind: 'renew', clientId: c.id,
      title: c.creditsRemaining <= 0 ? t('nudges.out', { name: c.fullName }) : t('nudges.low', { name: c.fullName, count: c.creditsRemaining }),
      detail: c.creditsRemaining < 0 ? t('nudges.overdrawnBody') : t('nudges.lowBody'),
    });
  }
  if (low.length > 3) {
    out.push({
      key: 'renew-more', kind: 'renew', count: low.length - 3,
      title: t('nudges.more', { count: low.length - 3 }), detail: t('nudges.moreBody'),
    });
  }

  // Then who may be drifting away. Running low is already said above.
  const risks = await atRisk(db, now);
  const each = <K extends Risk['kind']>(kind: K) =>
    risks.flatMap((c) => c.reasons.flatMap((r) => (r.kind === kind ? [{ ...c, r: r as Extract<Risk, { kind: K }> }] : [])));
  for (const c of each('inactive').sort((a, b) => b.r.days - a.r.days).slice(0, 2)) {
    out.push({
      key: `inactive-${c.id}`, kind: 'inactive', clientId: c.id,
      title: t('nudges.inactive', { name: c.name, count: c.r.days }),
      detail: t('nudges.inactiveBody'),
    });
  }
  for (const c of each('falling_attendance').slice(0, 2)) {
    out.push({
      key: `falling-${c.id}`, kind: 'falling', clientId: c.id,
      title: t('nudges.falling', { name: c.name }),
      detail: t('nudges.fallingBody', { recent: c.r.recent, previous: c.r.previous }),
    });
  }
  // One nudge about a pack is enough: someone already asked to renew is not asked twice.
  const renewing = new Set(low.map((c) => c.id));
  for (const c of each('pack_expiring').filter((x) => !renewing.has(x.id)).sort((a, b) => a.r.days - b.r.days).slice(0, 2)) {
    out.push({
      key: `expiring-${c.id}`, kind: 'expiring', clientId: c.id,
      title: c.r.days === 0 ? t('nudges.expiringToday', { name: c.name }) : t('nudges.expiring', { name: c.name, count: c.r.days }),
      detail: t('nudges.expiringBody', { sessions: t('counts.sessionsLeft', { count: c.r.credits }) }),
    });
  }

  const clearance = await db.select<{ id: string; fullName: string }>(
    `SELECT c.id, c.full_name AS fullName FROM clients c
      WHERE c.deleted_at IS NULL AND c.status = 'active'
        -- The latest questionnaire only, as the profile's flag reads it: a
        -- later PAR-Q with nothing to clear replaces an old flagged one.
        AND (SELECT CASE WHEN q.requires_clearance = 1 AND q.cleared_at IS NULL THEN 1 ELSE 0 END
               FROM parq_responses q WHERE q.client_id = c.id
              ORDER BY q.completed_at DESC, q.id DESC LIMIT 1) = 1`,
  );
  for (const c of clearance.slice(0, 2)) {
    out.push({
      key: `clear-${c.id}`, kind: 'clearance', clientId: c.id,
      title: t('nudges.clearance', { name: c.fullName }),
      detail: t('nudges.clearanceBody'),
    });
  }

  // Goals last: a reached goal is the good news of the day, and one slipping
  // close to its date is worth a conversation before it is missed.
  const goals = await goalAlerts(db, now);
  for (const g of goals.reached.slice(0, 2)) {
    out.push({
      key: `goal-reached-${g.id}`, kind: 'goal_reached', clientId: g.clientId,
      title: t('nudges.goalReached', { name: g.clientName }),
      detail: t('nudges.goalReachedBody', { goal: goalTitle(g) }),
    });
  }
  for (const g of goals.behind.slice(0, 2)) {
    const days = g.progress.daysLeft ?? 0;
    out.push({
      key: `goal-behind-${g.id}`, kind: 'goal_behind', clientId: g.clientId,
      title: days < 0
        ? t('nudges.goalPast', { name: g.clientName, count: -days })
        : t('nudges.goalDue', { name: g.clientName, count: days }),
      detail: t('nudges.goalBehindBody', { goal: goalTitle(g) }),
    });
  }

  return out;
}

export interface WeekGlance {
  booked: number;
  completed: number;
  remaining: number;
  /** Completed ÷ (completed + no-shows + late cancels), last 30 days. */
  attendanceRate: number | null;
  workoutsLogged: number;
}

function startOfWeek(d: Date): Date {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (s.getDay() + 6) % 7; // Monday = 0
  s.setDate(s.getDate() - dow);
  return s;
}

export async function weekGlance(db: Database, now = new Date()): Promise<WeekGlance> {
  const from = startOfWeek(now);
  const to = addLocalDays(from, 7);
  const counts = await db.selectOne<{ booked: number; completed: number; remaining: number }>(
    `SELECT count(*) AS booked,
            coalesce(sum(CASE WHEN sa.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
            coalesce(sum(CASE WHEN sa.status = 'scheduled' AND s.starts_at >= ? THEN 1 ELSE 0 END), 0) AS remaining
       FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE s.starts_at >= ? AND s.starts_at < ? AND coalesce(s.status, '') != 'cancelled'`,
    [now.toISOString(), from.toISOString(), to.toISOString()],
  );
  const rate = await db.selectOne<{ done: number; missed: number }>(
    `SELECT coalesce(sum(CASE WHEN sa.status = 'completed' THEN 1 ELSE 0 END), 0) AS done,
            coalesce(sum(CASE WHEN sa.status IN ('no_show','late_cancel') THEN 1 ELSE 0 END), 0) AS missed
       FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE s.starts_at >= ? AND s.starts_at < ?`,
    [new Date(now.getTime() - 30 * 86_400_000).toISOString(), now.toISOString()],
  );
  const workouts = await db.selectOne<{ n: number }>(
    `SELECT count(*) AS n FROM workout_sessions WHERE performed_on >= ? AND deleted_at IS NULL`,
    [localDay(from)],
  );
  const total = (rate?.done ?? 0) + (rate?.missed ?? 0);
  return {
    booked: counts?.booked ?? 0,
    completed: counts?.completed ?? 0,
    remaining: counts?.remaining ?? 0,
    attendanceRate: total > 0 ? (rate!.done / total) : null,
    workoutsLogged: workouts?.n ?? 0,
  };
}

/* ───────────────────────────── a client ───────────────────────────── */

/**
 * Estimated one-rep max, by Epley.
 *
 * Only meaningful for sets of roughly ten or fewer, so higher-rep sets are
 * left out of PR detection rather than inflating it.
 */
export function e1rm(loadGrams: number, reps: number): number {
  if (reps <= 0 || loadGrams <= 0) return 0;
  if (reps === 1) return loadGrams;
  return loadGrams * (1 + reps / 30);
}

export interface LiftRecord {
  exerciseId: string;
  name: string;
  bestE1rmGrams: number;
  bestLoadGrams: number;
  bestReps: number;
  on: string;
  sessions: number;
  /** Best e1RM per session, oldest first — the progression line. */
  history: { on: string; e1rm: number }[];
}

/** A client's main lifts and how they have moved. */
export async function liftRecords(db: Database, clientId: string, limit = 6): Promise<LiftRecord[]> {
  const rows = await db.select<{
    exerciseId: string; name: string; on: string; reps: number; load: number;
  }>(
    `SELECT sl.exercise_id AS exerciseId, coalesce(e.name, '') AS name, w.performed_on AS "on",
            sl.reps, sl.load_grams AS load
       FROM set_logs sl
       JOIN workout_sessions w ON w.id = sl.workout_session_id
       LEFT JOIN exercises e ON e.id = sl.exercise_id
      WHERE w.client_id = ? AND w.deleted_at IS NULL
        AND sl.completed = 1 AND sl.is_warmup = 0
        AND sl.reps BETWEEN 1 AND 12 AND sl.load_grams > 0
      ORDER BY w.performed_on`,
    [clientId],
  );

  const byExercise = new Map<string, LiftRecord & { perDay: Map<string, number> }>();
  for (const r of rows) {
    let rec = byExercise.get(r.exerciseId);
    if (!rec) {
      rec = {
        exerciseId: r.exerciseId, name: r.name, bestE1rmGrams: 0, bestLoadGrams: 0, bestReps: 0,
        on: r.on, sessions: 0, history: [], perDay: new Map(),
      };
      byExercise.set(r.exerciseId, rec);
    }
    const est = e1rm(r.load, r.reps);
    if (est > rec.bestE1rmGrams) {
      rec.bestE1rmGrams = est; rec.bestLoadGrams = r.load; rec.bestReps = r.reps; rec.on = r.on;
    }
    rec.perDay.set(r.on, Math.max(rec.perDay.get(r.on) ?? 0, est));
  }

  return [...byExercise.values()]
    .map(({ perDay, ...rec }) => ({
      ...rec,
      sessions: perDay.size,
      history: [...perDay].map(([on, v]) => ({ on, e1rm: v })),
    }))
    .sort((a, b) => b.sessions - a.sessions || b.bestE1rmGrams - a.bestE1rmGrams)
    .slice(0, limit);
}

/**
 * Whether a just-logged set is a personal record for this client.
 *
 * Compared against every earlier completed working set on the same lift, in
 * other workouts — a PR is beating your past, not your previous set today.
 */
export async function isPersonalRecord(
  db: Database, clientId: string, exerciseId: string, workoutId: string, loadGrams: number, reps: number,
): Promise<{ e1rm: boolean; load: boolean }> {
  if (reps < 1 || reps > 12 || loadGrams <= 0) return { e1rm: false, load: false };
  const best = await db.selectOne<{ maxLoad: number | null; maxE1: number | null; n: number }>(
    `SELECT max(sl.load_grams) AS maxLoad, max(sl.load_grams * (1 + sl.reps / 30.0)) AS maxE1, count(*) AS n
       FROM set_logs sl JOIN workout_sessions w ON w.id = sl.workout_session_id
      WHERE w.client_id = ? AND sl.exercise_id = ? AND w.id != ?
        AND sl.completed = 1 AND sl.is_warmup = 0 AND sl.reps BETWEEN 1 AND 12`,
    [clientId, exerciseId, workoutId],
  );
  // A first-ever set is not a record worth celebrating; there is nothing to beat.
  if (!best || best.n === 0) return { e1rm: false, load: false };
  return {
    e1rm: e1rm(loadGrams, reps) > (best.maxE1 ?? 0) + 1,
    load: loadGrams > (best.maxLoad ?? 0),
  };
}

/** Sessions attended ÷ sessions booked over the last `days`, for one client. */
export async function adherence(db: Database, clientId: string, days = 30, now = new Date()) {
  const r = await db.selectOne<{ done: number; total: number }>(
    `SELECT coalesce(sum(CASE WHEN sa.status = 'completed' THEN 1 ELSE 0 END), 0) AS done,
            coalesce(sum(CASE WHEN sa.status IN ('completed','no_show','late_cancel') THEN 1 ELSE 0 END), 0) AS total
       FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE sa.client_id = ? AND s.starts_at >= ? AND s.starts_at < ?`,
    [clientId, new Date(now.getTime() - days * 86_400_000).toISOString(), now.toISOString()],
  );
  return { done: r?.done ?? 0, total: r?.total ?? 0, rate: r && r.total > 0 ? r.done / r.total : null };
}

export interface ClientFlag {
  key: string;
  label: string;
  hue: 'red' | 'orange' | 'gray';
}

/** Intake and compliance gaps worth seeing before a session. */
export async function clientFlags(db: Database, clientId: string): Promise<ClientFlag[]> {
  const flags: ClientFlag[] = [];
  const { t } = currentI18n();
  const parq = await db.selectOne<{ requires_clearance: number | null; cleared_at: string | null }>(
    `SELECT requires_clearance, cleared_at FROM parq_responses WHERE client_id = ?
      ORDER BY completed_at DESC, id DESC LIMIT 1`,
    [clientId],
  );
  if (!parq) flags.push({ key: 'parq', label: t('flags.parq'), hue: 'orange' });
  else if (parq.requires_clearance === 1 && !parq.cleared_at) flags.push({ key: 'clearance', label: t('flags.clearance'), hue: 'red' });
  const waiver = await db.selectOne<{ n: number }>(
    `SELECT count(*) AS n FROM waiver_signatures WHERE client_id = ?`, [clientId],
  );
  if ((waiver?.n ?? 0) === 0) flags.push({ key: 'waiver', label: t('flags.waiver'), hue: 'orange' });
  return flags;
}

/* ───────────────────────────── business ───────────────────────────── */

export interface MonthTotal {
  month: string; // YYYY-MM
  label: string;
  minor: number;
}

/** Money recorded as received, per calendar month, oldest first. */
export async function collectedByMonth(db: Database, months = 6, now = new Date()): Promise<MonthTotal[]> {
  const start = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
  const rows = await db.select<{ month: string; minor: number }>(
    `SELECT substr(received_on, 1, 7) AS month, sum(amount_minor) AS minor
       FROM payments
      WHERE received_on >= ? AND reversed_by IS NULL AND reverses_id IS NULL
      GROUP BY substr(received_on, 1, 7)`,
    [localDay(start)],
  );
  const map = new Map(rows.map((r) => [r.month, r.minor]));
  const out: MonthTotal[] = [];
  for (let i = 0; i < months; i++) {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    out.push({ month: key, label: dateText(d, { month: 'short' }), minor: map.get(key) ?? 0 });
  }
  return out;
}

export interface PracticeStats {
  activeClients: number;
  newThisMonth: number;
  sessionsThisMonth: number;
  noShowRate: number | null;
  prepaidCredits: number;
  averagePackMinor: number | null;
}

export async function practiceStats(db: Database, now = new Date()): Promise<PracticeStats> {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const clients = await db.selectOne<{ active: number; fresh: number }>(
    `SELECT coalesce(sum(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
            coalesce(sum(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS fresh
       FROM clients WHERE deleted_at IS NULL`,
    [monthStart],
  );
  const sessions = await db.selectOne<{ done: number; noShow: number; marked: number }>(
    `SELECT coalesce(sum(CASE WHEN sa.status = 'completed' THEN 1 ELSE 0 END), 0) AS done,
            coalesce(sum(CASE WHEN sa.status = 'no_show' THEN 1 ELSE 0 END), 0) AS noShow,
            coalesce(sum(CASE WHEN sa.status != 'scheduled' THEN 1 ELSE 0 END), 0) AS marked
       FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE s.starts_at >= ?`,
    [monthStart],
  );
  const credits = await db.selectOne<{ n: number }>(
    `SELECT coalesce(sum(credits_remaining), 0) AS n FROM packages WHERE status = 'active' AND credits_remaining > 0`,
  );
  const packs = await db.selectOne<{ avg: number | null }>(
    `SELECT avg(credits_total * unit_price_minor) AS avg FROM packages WHERE credits_total > 0`,
  );
  return {
    activeClients: clients?.active ?? 0,
    newThisMonth: clients?.fresh ?? 0,
    sessionsThisMonth: sessions?.done ?? 0,
    noShowRate: sessions && sessions.marked > 0 ? sessions.noShow / sessions.marked : null,
    prepaidCredits: credits?.n ?? 0,
    averagePackMinor: packs?.avg ? Math.round(packs.avg) : null,
  };
}

export interface PaymentRow {
  id: string;
  invoiceId: string;
  clientName: string;
  amountMinor: number;
  currency: string;
  instrument: string;
  receivedOn: string;
  reference: string;
  invoiceNumber: string | null;
}

export async function recentPayments(db: Database, limit = 20): Promise<PaymentRow[]> {
  return db.select<PaymentRow>(
    `SELECT p.id, p.invoice_id AS invoiceId, coalesce(c.full_name, '') AS clientName, p.amount_minor AS amountMinor,
            coalesce(p.currency, '') AS currency, coalesce(p.instrument, '') AS instrument,
            p.received_on AS receivedOn, coalesce(p.reference, '') AS reference, i.number AS invoiceNumber
       FROM payments p
       LEFT JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN clients c ON c.id = coalesce(p.client_id, i.client_id)
      WHERE ${STANDING_PAYMENT}
      ORDER BY p.received_on DESC, p.created_at DESC LIMIT ?`,
    [limit],
  );
}
