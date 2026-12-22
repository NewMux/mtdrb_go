/**
 * Invoices that repeat: a retainer on the first of the month, a block of ten
 * every four weeks.
 *
 * Arranged on the phone, with or without signal, and made by the server, which
 * is the only one that can number an invoice. So `next_run_on` here is this
 * device's reading of the rule until the server answers with its own; both
 * follow internal/billing/recurring.go, and the tests on each side check the
 * same dates.
 */

import type { Schema } from '@/api/conformance';
import type { Database } from '@/db/types';
import { localDay } from '@/lib/day';
import { newId } from '@/lib/id';
import { requestResync } from '@/db/migrate';
import { act } from './actions';

export type Cadence = 'weekly' | 'monthly';
export type RecurringLine = Schema<'RecurringLine'>;
export type RecurringProblem = NonNullable<Schema<'RecurringInvoice'>['problem']>;

export interface RecurringInvoice {
  id: string;
  clientId: string;
  clientName: string;
  currency: string;
  lines: RecurringLine[];
  totalMinor: number;
  notes: string;
  cadence: Cadence;
  every: number;
  startsOn: string;
  endsOn: string | null;
  /** Null when there are no more to come. */
  nextRunOn: string | null;
  lastRunOn: string | null;
  autoIssue: boolean;
  dueDays: number | null;
  paymentMethodId: string | null;
  paused: boolean;
  problem: RecurringProblem | null;
}

/** What the form decides; the rest is worked out. */
export type RecurringTerms = Pick<RecurringInvoice,
  'clientId' | 'currency' | 'lines' | 'notes' | 'cadence' | 'every' | 'startsOn' | 'endsOn' | 'autoIssue' | 'dueDays' | 'paymentMethodId'>;

/* ──────────────────────────────── dates ───────────────────────────────── */

const DAY_MS = 86_400_000;

// Days as whole numbers in UTC, where every day is as long as the next: a
// clock change must not move an invoice.
const toNumber = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / DAY_MS;
const toDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const plusDays = (day: string, n: number) => toDay(toNumber(day) + n);

/**
 * The nth date of a schedule. A monthly one on the 31st falls on the last day
 * of a shorter month and goes back to the 31st after it, which is why each is
 * counted from the start and not from the one before.
 */
function occurrence(start: string, cadence: Cadence, every: number, n: number): string {
  if (cadence === 'weekly') return plusDays(start, 7 * every * n);
  const [y, m, d] = [Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1 + every * n, Number(start.slice(8, 10))];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toDay(Date.UTC(y, m, Math.min(d, last)) / DAY_MS);
}

type Schedule = Pick<RecurringTerms, 'startsOn' | 'cadence' | 'every' | 'endsOn'>;

/** The first date of a schedule on or after a day, or null once it has ended. */
export function nextFrom(s: Schedule, day: string): string | null {
  let n = 0;
  if (day > s.startsOn) {
    // Start just below the answer: no interval is longer than the one divided by.
    const span = (s.cadence === 'weekly' ? 7 : 31) * s.every;
    n = Math.max(0, Math.floor((toNumber(day) - toNumber(s.startsOn)) / span) - 1);
  }
  for (; ; n++) {
    const on = occurrence(s.startsOn, s.cadence, s.every, n);
    if (on < day) continue;
    return s.endsOn !== null && on > s.endsOn ? null : on;
  }
}

/** The next few dates of a schedule, to show what a form's answers mean. */
export function comingDates(s: Schedule, from: string, count = 3): string[] {
  const out: string[] = [];
  for (let day: string | null = nextFrom(s, from); day !== null && out.length < count; day = nextFrom(s, plusDays(day, 1))) out.push(day);
  return out;
}

/** How far back a first invoice may be dated and still be made, as on the server. */
const START_GRACE = 7;

/**
 * The day a schedule is billed from as it is saved. A new one dated long ago
 * does not bill the past; a changed one never bills a day already made, and
 * keeps a date that is due and not yet made while the schedule has not moved.
 */
export function billedFrom(s: Schedule, was: RecurringInvoice | null, today = localDay()): string {
  if (!was) return s.startsOn >= plusDays(today, -START_GRACE) ? s.startsOn : today;
  if (was.lastRunOn !== null && was.lastRunOn >= today) return plusDays(was.lastRunOn, 1);
  const moved = was.startsOn !== s.startsOn || was.cadence !== s.cadence || was.every !== s.every;
  return was.nextRunOn !== null && was.nextRunOn < today && !was.paused && !moved ? was.nextRunOn : today;
}

/* ─────────────────────────────── reading ──────────────────────────────── */

type Row = Omit<RecurringInvoice, 'lines' | 'totalMinor' | 'autoIssue' | 'paused'> & { lines: string; autoIssue: number; paused: number };

const SELECT = `
  SELECT r.id, r.client_id AS clientId, coalesce(c.full_name, '') AS clientName, coalesce(r.currency, '') AS currency,
         r.lines, coalesce(r.notes, '') AS notes, r.cadence, r.every, r.starts_on AS startsOn, r.ends_on AS endsOn,
         r.next_run_on AS nextRunOn, r.last_run_on AS lastRunOn, coalesce(r.auto_issue, 0) AS autoIssue,
         r.due_days AS dueDays, r.payment_method_id AS paymentMethodId, r.paused_at IS NOT NULL AS paused, r.problem
    FROM recurring_invoices r LEFT JOIN clients c ON c.id = r.client_id
   WHERE r.deleted_at IS NULL`;

function read(row: Row): RecurringInvoice {
  const lines = JSON.parse(row.lines) as RecurringLine[];
  return {
    ...row, lines, autoIssue: row.autoIssue === 1, paused: row.paused === 1,
    totalMinor: lines.reduce((n, l) => n + l.quantity * l.unit_price_minor, 0),
  };
}

/** Repeating invoices, the next to come first; paused and ended ones last. */
export async function listRecurring(db: Database, clientId?: string): Promise<RecurringInvoice[]> {
  const rows = await db.select<Row>(
    `${SELECT} ${clientId ? 'AND r.client_id = ?' : ''}
      ORDER BY r.next_run_on IS NULL OR r.paused_at IS NOT NULL, r.next_run_on, clientName, r.id`,
    clientId ? [clientId] : [],
  );
  return rows.map(read);
}

export async function recurringById(db: Database, id: string): Promise<RecurringInvoice | null> {
  const row = await db.selectOne<Row>(`${SELECT} AND r.id = ?`, [id]);
  return row ? read(row) : null;
}

/* ─────────────────────────────── changing ─────────────────────────────── */

/** Arranges a repeating invoice, or changes one. Returns its id. */
export async function saveRecurring(db: Database, terms: RecurringTerms, id?: string, today = localDay()): Promise<string> {
  const was = id ? await recurringById(db, id) : null;
  const key = id ?? newId();
  const notes = terms.notes.trim();
  const next = nextFrom(terms, billedFrom(terms, was, today));
  await act(db, 'recurring_invoice.save', {
    id: key, client_id: terms.clientId, lines: terms.lines, notes, cadence: terms.cadence, every: terms.every,
    starts_on: terms.startsOn, ends_on: terms.endsOn, auto_issue: terms.autoIssue, due_days: terms.dueDays,
    payment_method_id: terms.paymentMethodId,
  }, async () => {
    const now = new Date().toISOString();
    const values = [JSON.stringify(terms.lines), notes, terms.cadence, terms.every, terms.startsOn, terms.endsOn, next,
      terms.autoIssue ? 1 : 0, terms.dueDays, terms.paymentMethodId, now];
    if (was) {
      await db.execute(
        `UPDATE recurring_invoices SET lines = ?, notes = ?, cadence = ?, every = ?, starts_on = ?, ends_on = ?, next_run_on = ?,
                auto_issue = ?, due_days = ?, payment_method_id = ?, updated_at = ?,
                problem = CASE WHEN paused_at IS NULL THEN NULL ELSE problem END
          WHERE id = ?`, [...values, key]);
    } else {
      await db.execute(
        `INSERT INTO recurring_invoices (lines, notes, cadence, every, starts_on, ends_on, next_run_on, auto_issue, due_days,
           payment_method_id, updated_at, id, client_id, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...values, key, terms.clientId, terms.currency, now]);
    }
  });
  return key;
}

/** Stops one, or starts it again. Dates that passed while it was stopped are not made up for. */
export async function pauseRecurring(db: Database, r: RecurringInvoice, paused: boolean, today = localDay()): Promise<void> {
  if (r.paused === paused) return;
  await act(db, 'recurring_invoice.pause', { id: r.id, paused }, async () => {
    const now = new Date().toISOString();
    if (paused) {
      await db.execute('UPDATE recurring_invoices SET paused_at = ?, updated_at = ? WHERE id = ?', [now, now, r.id]);
      return;
    }
    const from = r.lastRunOn !== null && r.lastRunOn >= today ? plusDays(r.lastRunOn, 1) : today;
    await db.execute(
      'UPDATE recurring_invoices SET paused_at = NULL, problem = NULL, next_run_on = ?, updated_at = ? WHERE id = ?',
      [nextFrom(r, from), now, r.id]);
  });
}

/** Ends one for good. The invoices it made stay. */
export async function deleteRecurring(db: Database, id: string): Promise<void> {
  await act(db, 'recurring_invoice.delete', { id }, async () => {
    const now = new Date().toISOString();
    await db.execute('UPDATE recurring_invoices SET deleted_at = ?, updated_at = ? WHERE id = ?', [now, now, id]);
  });
}

/**
 * Undoes a change the server refused, once the trainer gives up on it. The row
 * goes and the collection is asked for again: what comes back is the server's
 * version, and for one it never took, nothing.
 */
export async function dropRefusedRecurring(db: Database, entry: { type: string; data: Record<string, unknown> }): Promise<void> {
  if (!entry.type.startsWith('recurring_invoice.')) return;
  await db.execute('DELETE FROM recurring_invoices WHERE id = ?', [String(entry.data.id)]);
  await requestResync(db, ['recurring_invoices']);
}
