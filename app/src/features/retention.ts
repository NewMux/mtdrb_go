/**
 * Who might be leaving, and how the practice is doing.
 *
 * Worked out from the records on this device, so it is there without signal.
 * The definitions are the server's (internal/insights/service.go), so that the
 * phone and the API never tell a trainer two different things: change both
 * together. The one figure a device cannot answer is what was *earned*, which
 * is the ledger's; here a client's money is what was collected from them, and
 * is only ever called that.
 *
 * A client trained on a day they attended a session or had a workout logged,
 * on the clock on the wall.
 */

import type { Database } from '@/db/types';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { STANDING_PAYMENT } from './queries';
import { inactiveAfterDays, lowBalanceThreshold } from './settings';

/** How soon a pack's end is worth a message. */
const EXPIRING_WITHIN = 14;
/** Each half of the attendance comparison. */
const TREND_DAYS = 28;
/** From two sessions to one is a holiday, not a trend. */
const TREND_FLOOR = 3;

export type Risk =
  /** Nothing trained for this many days, and nothing booked. */
  | { kind: 'inactive'; days: number }
  /** Sessions attended in the last four weeks, and the four before them. */
  | { kind: 'falling_attendance'; recent: number; previous: number }
  /** A pack with sessions left on it ends in this many days. */
  | { kind: 'pack_expiring'; days: number; credits: number }
  | { kind: 'low_credits'; credits: number };

export interface AtRiskClient { id: string; name: string; reasons: Risk[] }

/** Whether there is more to it than a pack to renew: they come less, or not at all, or lose what they paid for. */
export const mayLeave = (c: AtRiskClient): boolean => c.reasons.some((r) => r.kind !== 'low_credits');

/** Whole days from one calendar day to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000);
}

interface TrainedDay { clientId: string; day: string; session: boolean }

/** Every day anyone trained, up to today. */
async function trainedDays(db: Database, today: string): Promise<TrainedDay[]> {
  const sessions = await db.select<{ clientId: string; at: string }>(
    `SELECT sa.client_id AS clientId, s.starts_at AS at FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
      WHERE sa.status = 'completed'`);
  const workouts = await db.select<{ clientId: string; day: string }>(
    `SELECT client_id AS clientId, performed_on AS day FROM workout_sessions WHERE deleted_at IS NULL AND performed_on IS NOT NULL`);
  return [
    // Turned into days here and not cut from the text: an evening session in
    // New York is already tomorrow in UTC.
    ...sessions.map((s) => ({ clientId: s.clientId, day: localDay(new Date(s.at)), session: true })),
    ...workouts.map((w) => ({ clientId: w.clientId, day: w.day.slice(0, 10), session: false })),
  ].filter((x) => x.day <= today);
}

/** Active clients with a reason to talk to them, by name. */
export async function atRisk(db: Database, now = new Date()): Promise<AtRiskClient[]> {
  const today = localDay(now);
  const [inactiveAfter, threshold, trained] = [await inactiveAfterDays(db), await lowBalanceThreshold(db), await trainedDays(db, today)];
  const clients = await db.select<{ id: string; name: string; booked: number }>(
    `SELECT c.id, c.full_name AS name,
            EXISTS (SELECT 1 FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id
                     WHERE sa.client_id = c.id AND sa.status = 'scheduled' AND s.starts_at >= ?
                       AND coalesce(s.status, '') != 'cancelled') AS booked
       FROM clients c WHERE c.deleted_at IS NULL AND c.status = 'active' ORDER BY c.full_name, c.id`, [now.toISOString()]);
  const packs = await db.select<{ clientId: string; credits: number; expiresAt: string | null; status: string }>(
    `SELECT client_id AS clientId, coalesce(credits_remaining, 0) AS credits, expires_at AS expiresAt, coalesce(status, '') AS status
       FROM packages WHERE coalesce(status, '') != 'void' ORDER BY expires_at, id`);

  const mine = <T extends { clientId: string }>(rows: T[]) => {
    const by = new Map<string, T[]>();
    for (const r of rows) {
      const own = by.get(r.clientId);
      if (own) own.push(r); else by.set(r.clientId, [r]);
    }
    return (id: string) => by.get(id) ?? [];
  };
  const daysOf = mine(trained);
  const packsOf = mine(packs);
  const recentFrom = localDay(addLocalDays(now, -TREND_DAYS));
  const previousFrom = localDay(addLocalDays(now, -2 * TREND_DAYS));

  const out: AtRiskClient[] = [];
  for (const c of clients) {
    const reasons: Risk[] = [];
    const days = daysOf(c.id);
    const last = days.reduce((max, d) => (d.day > max ? d.day : max), '');
    const recent = days.filter((d) => d.session && d.day > recentFrom).length;
    const previous = days.filter((d) => d.session && d.day <= recentFrom && d.day > previousFrom).length;
    const since = last ? daysBetween(last, today) : 0;
    // Gone quiet says all that falling attendance would.
    if (last && since >= inactiveAfter && !c.booked) reasons.push({ kind: 'inactive', days: since });
    else if (previous >= TREND_FLOOR && recent * 3 <= previous * 2) reasons.push({ kind: 'falling_attendance', recent, previous });

    const held = packsOf(c.id);
    const ending = held.find((p) => p.status === 'active' && p.credits > 0 && p.expiresAt !== null
      && p.expiresAt >= today && daysBetween(today, p.expiresAt) <= EXPIRING_WITHIN);
    if (ending) reasons.push({ kind: 'pack_expiring', days: daysBetween(today, ending.expiresAt!), credits: ending.credits });
    // Someone who never bought a pack is not running out of one.
    const credits = held.filter((p) => (p.status === 'active' || p.status === 'exhausted') && (p.expiresAt === null || p.expiresAt >= today))
      .reduce((n, p) => n + p.credits, 0);
    if (held.length > 0 && credits <= threshold) reasons.push({ kind: 'low_credits', credits });

    if (reasons.length > 0) out.push({ id: c.id, name: c.name, reasons });
  }
  return out;
}

export interface RetentionMonth {
  /** Its first day. */
  month: string;
  /** Trained at least once in it. */
  clients: number;
  /** Of the month before's clients, how many came back in it. */
  returned: number;
  previous: number;
  /** This month is not over: whoever has not been yet still may. */
  finished: boolean;
}

export interface PracticeInsights {
  from: string;
  months: RetentionMonth[];
  /** The share of clients who came back the following month, over finished months. */
  retention: { rate: number | null; returned: number; of: number };
  /** First to last day trained, averaged; those still training count as far as they have got. */
  lifetime: { averageDays: number | null; clients: number };
  attendance: { completed: number; noShows: number; lateCancels: number; noShowRate: number | null; lateCancelRate: number | null };
  /** Busiest first. Weekday 0 is Sunday. */
  busiest: { weekday: number; hour: number; sessions: number }[];
  /** Money received from each client in the period, most first. Not what was earned. */
  collected: { clientId: string; name: string; minor: number }[];
}

const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);

/** The practice over the last so many calendar months, this one included. */
export async function practiceInsights(db: Database, months = 6, now = new Date()): Promise<PracticeInsights> {
  const today = localDay(now);
  const start = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
  const from = localDay(start);
  const trained = await trainedDays(db, today);

  const seen = new Map<string, Set<string>>();
  for (const t of trained) {
    const key = t.day.slice(0, 7);
    seen.set(key, (seen.get(key) ?? new Set()).add(t.clientId));
  }
  const in_ = (d: Date) => seen.get(localDay(d).slice(0, 7)) ?? new Set<string>();
  const byMonth = Array.from({ length: months }, (_, i): RetentionMonth => {
    const month = new Date(start.getFullYear(), start.getMonth() + i, 1);
    const [clients, before] = [in_(month), in_(new Date(month.getFullYear(), month.getMonth() - 1, 1))];
    return {
      month: localDay(month), clients: clients.size, returned: [...before].filter((id) => clients.has(id)).length,
      previous: before.size, finished: i < months - 1,
    };
  });
  const finished = byMonth.filter((m) => m.finished);
  const returned = finished.reduce((n, m) => n + m.returned, 0);
  const of = finished.reduce((n, m) => n + m.previous, 0);

  const known = new Set((await db.select<{ id: string }>('SELECT id FROM clients WHERE deleted_at IS NULL')).map((c) => c.id));
  const spans = new Map<string, [string, string]>();
  for (const t of trained) {
    if (!known.has(t.clientId)) continue;
    const s = spans.get(t.clientId) ?? [t.day, t.day];
    spans.set(t.clientId, [t.day < s[0] ? t.day : s[0], t.day > s[1] ? t.day : s[1]]);
  }
  const stayed = [...spans.values()].map(([a, b]) => daysBetween(a, b));

  const ended = await db.selectOne<{ completed: number; noShows: number; lateCancels: number }>(
    `SELECT coalesce(sum(sa.status = 'completed'), 0) AS completed, coalesce(sum(sa.status = 'no_show'), 0) AS noShows,
            coalesce(sum(sa.status = 'late_cancel'), 0) AS lateCancels
       FROM session_attendees sa JOIN sessions s ON s.id = sa.session_id WHERE s.starts_at >= ? AND s.starts_at <= ?`,
    [start.toISOString(), now.toISOString()]);
  const { completed, noShows, lateCancels } = ended ?? { completed: 0, noShows: 0, lateCancels: 0 };
  const all = completed + noShows + lateCancels;

  const starts = await db.select<{ at: string }>(
    `SELECT starts_at AS at FROM sessions WHERE coalesce(status, '') != 'cancelled' AND starts_at >= ? AND starts_at <= ?`,
    [start.toISOString(), now.toISOString()]);
  const hours = new Map<number, number>();
  for (const { at } of starts) {
    const d = new Date(at);
    const key = d.getDay() * 24 + d.getHours();
    hours.set(key, (hours.get(key) ?? 0) + 1);
  }

  const collected = await db.select<PracticeInsights['collected'][number]>(
    `SELECT c.id AS clientId, c.full_name AS name, sum(p.amount_minor) AS minor
       FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id JOIN clients c ON c.id = coalesce(p.client_id, i.client_id)
      WHERE ${STANDING_PAYMENT} AND p.received_on >= ? AND p.received_on <= ?
      GROUP BY c.id, c.full_name ORDER BY minor DESC, c.full_name, c.id`, [from, today]);

  return {
    from, months: byMonth,
    retention: { rate: rate(returned, of), returned, of },
    lifetime: { averageDays: stayed.length > 0 ? Math.round(stayed.reduce((a, b) => a + b, 0) / stayed.length) : null, clients: stayed.length },
    attendance: { completed, noShows, lateCancels, noShowRate: rate(noShows, all), lateCancelRate: rate(lateCancels, all) },
    busiest: [...hours].map(([key, sessions]) => ({ weekday: Math.floor(key / 24), hour: key % 24, sessions }))
      .sort((a, b) => b.sessions - a.sessions || a.weekday - b.weekday || a.hour - b.hour),
    collected,
  };
}
