/**
 * The sync engine.
 *
 * Pull writes server rows into the local mirror; push drains the outbox. They
 * run in that order on purpose — sending first would have the device pull back
 * its own writes a moment later and briefly show stale values over fresh ones.
 *
 * Nothing here decides *what* an operation means. The server does that, and
 * the engine's job is only to get the queue there and the answers back.
 */

import type { Database } from '@/db/types';
import { getMeta, setMeta } from '@/db/types';
import { SYNC_TABLES, type SyncTable } from '@/db/schema';
import { forgetClient } from '@/db/forget';
import { clearResync, pendingResync } from '@/db/migrate';
import { ApiClient, NetworkError } from '@/api/client';
import type { PushOperation } from '@/api/types';
import * as outbox from './outbox';

const CURSOR_KEY = 'sync.cursor';

export interface SyncReport {
  pulled: number;
  pushed: number;
  conflicts: number;
  rejected: number;
  /** True when the device is offline; not an error, just a fact. */
  offline: boolean;
  error?: string;
  /** What was thrown, for the app to put into the trainer's language. */
  cause?: unknown;
}

const syncTableSet = new Set<string>(SYNC_TABLES);

/**
 * Writes a pulled row into the local mirror.
 *
 * The column list comes from the row itself rather than from a local schema
 * constant, so a field the server adds arrives without a client release —
 * provided the column exists locally. Unknown columns are dropped rather than
 * throwing, because a device that refuses to sync after a server deploy is
 * worse than one that is briefly missing a field.
 */
async function upsertRow(
  db: Database,
  table: SyncTable,
  row: Record<string, unknown>,
  knownColumns: Set<string>,
): Promise<void> {
  const columns = Object.keys(row).filter((c) => knownColumns.has(c));
  if (columns.length === 0 || !columns.includes('id')) return;

  const values = columns.map((c) => {
    const value = row[c];
    if (value === null || value === undefined) return null;
    // SQLite has no boolean or object types.
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'object') return JSON.stringify(value);
    if (typeof value === 'string') return canonicalInstant(value);
    return value;
  });

  if (table === 'set_logs') {
    // A removed set is dropped rather than kept with a mark, so the history,
    // records and goals that read this table need not each remember to skip it.
    // By id only: the set done again in its place is another row.
    if (row.deleted_at) {
      await db.execute(`DELETE FROM set_logs WHERE id = ?`, [row.id]);
      return;
    }
    // Removed here and not sent yet. The pull runs before the push, so the
    // server may still be describing the set the trainer just took away.
    const removing = await db.selectOne(
      `SELECT 1 AS yes FROM outbox
        WHERE type = 'workout.delete_set' AND status = 'pending' AND json_extract(data, '$.id') = ?`,
      [row.id],
    );
    if (removing) return;
  }

  // One row per place in a workout, on the server as here. The same slot
  // swapped on two devices keeps the first one's id.
  if (table === 'workout_exercises' && row.workout_session_id && row.slot_id) {
    await db.execute(
      `DELETE FROM workout_exercises WHERE workout_session_id = ? AND slot_id = ? AND id <> ?`,
      [row.workout_session_id, row.slot_id, row.id],
    );
  }

  // A set is identified by (workout, exercise, set index), not by its id: the
  // server upserts on that natural key. Two devices logging the same set mint
  // different ids, so without this the loser's row survives locally alongside
  // the winner's and the trainer sees set 1 twice, for ever.
  if (table === 'set_logs' && row.workout_session_id && row.exercise_id) {
    await db.execute(
      `DELETE FROM set_logs
        WHERE workout_session_id = ? AND exercise_id = ? AND set_index = ? AND id <> ?`,
      [row.workout_session_id, row.exercise_id, row.set_index ?? null, row.id],
    );
  }

  // One signature per client and waiver, on the server as here. Signed on
  // two devices with no signal, the second is answered with the first, and
  // the device's own copy has to go when the first arrives.
  if (table === 'waiver_signatures' && row.client_id && row.waiver_id) {
    await db.execute(
      `DELETE FROM waiver_signatures WHERE client_id = ? AND waiver_id = ? AND id <> ?`,
      [row.client_id, row.waiver_id, row.id],
    );
  }

  // Erased on another device, or on the web: this one forgets them as well.
  if (table === 'clients' && row.erased_at) await forgetClient(db, String(row.id));

  const placeholders = columns.map(() => '?').join(', ');
  const updates = columns
    .filter((c) => c !== 'id')
    .map((c) => `${c} = excluded.${c}`)
    .join(', ');

  await db.execute(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})
     ON CONFLICT (id) DO UPDATE SET ${updates}`,
    values,
  );
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Rewrites a timestamp into the one form the device stores: UTC, with
 * milliseconds, ending in Z — exactly what `Date.toISOString()` produces.
 *
 * Every time-window query on the device compares these as strings, which is
 * only correct if they share a format. Postgres renders a timestamptz as
 * "2026-10-20T07:00:00+00:00" (and in the session's own offset, if that is not
 * UTC), while a row the device wrote itself says "2026-10-20T07:00:00.000Z".
 * Compared as text, "+" sorts before ".", so a session starting exactly at the
 * edge of a window fell outside it — and with a non-UTC offset the ordering is
 * simply wrong. Normalising on the way in fixes every comparison at once.
 *
 * Plain dates ("2026-10-20") are left as they are: they are days, not
 * instants, and have no offset to reconcile.
 */
export function canonicalInstant(value: string): string {
  if (!INSTANT.test(value)) return value;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : new Date(ms).toISOString();
}

/** Reads a local table's columns, so a pulled row can be matched to them. */
async function columnsOf(db: Database, table: string): Promise<Set<string>> {
  const rows = await db.select<{ name: string }>(`PRAGMA table_info(${table})`);
  return new Set(rows.map((r) => r.name));
}

/**
 * Pulls changes and writes them locally.
 *
 * Loops while the server says there is more, so a first sync on a busy account
 * completes rather than arriving one page per interval.
 */
export async function pull(db: Database, api: ApiClient): Promise<number> {
  const columnCache = new Map<string, Set<string>>();
  let pulled = 0;
  let cursor = (await getMeta(db, CURSOR_KEY)) ?? '';
  // Collections a schema upgrade needs again from the start. Sent on the
  // first page only, so an upgrade that lands while offline is still honoured
  // on the next connection.
  let reset = await pendingResync(db);

  for (let page = 0; page < 100; page++) {
    const result = await api.pull(cursor, 500, reset);

    for (const change of result.changes) {
      if (!syncTableSet.has(change.collection)) {
        // A collection this client does not know about. Ignored rather than
        // fatal: an older app talking to a newer server should keep working.
        continue;
      }
      const table = change.collection as SyncTable;
      let columns = columnCache.get(table);
      if (!columns) {
        columns = await columnsOf(db, table);
        columnCache.set(table, columns);
      }
      for (const row of change.rows) {
        await upsertRow(db, table, row, columns);
        pulled++;
      }
    }

    cursor = result.cursor;
    // Persisted per page, so an interrupted first sync resumes rather than
    // starting over. The resync request is spent in the same transaction as
    // the cursor that answered it, and not before: cleared as soon as the
    // response arrived, a page that then failed to apply (or an app killed
    // mid-page) left the request gone while the stored cursor was still past
    // the rows the upgrade needed, so they never came back.
    await db.transaction(async () => {
      await setMeta(db, CURSOR_KEY, cursor);
      if (reset.length > 0) await clearResync(db);
    });
    reset = [];

    if (!result.has_more) break;
  }
  return pulled;
}

/**
 * Drains the outbox.
 *
 * Operations refused by the server are parked with their reason rather than
 * retried, so the queue cannot jam behind one that will never succeed — and
 * the trainer gets told.
 */
export async function push(
  db: Database,
  api: ApiClient,
): Promise<{ pushed: number; conflicts: number; rejected: number }> {
  const entries = await outbox.pending(db);
  if (entries.length === 0) return { pushed: 0, conflicts: 0, rejected: 0 };

  const operations: PushOperation[] = entries.map((e) => ({
    id: e.id,
    type: e.type,
    queued_at: e.queued_at,
    data: e.data,
  }));

  let result;
  try {
    result = await api.push(operations);
  } catch (error) {
    if (error instanceof NetworkError) {
      // Still pending; the next run tries again.
      await outbox.recordAttempt(db, entries.map((e) => e.id));
      throw error;
    }
    throw error;
  }

  const applied: string[] = [];
  let conflicts = 0;
  let rejected = 0;

  for (const outcome of result.results) {
    if (outcome.status === 'applied') {
      applied.push(outcome.id);
      continue;
    }
    if (outcome.status === 'conflict') conflicts++;
    else rejected++;

    await outbox.markFailed(
      db,
      outcome.id,
      outcome.status,
      outcome.code ?? 'unknown',
      outcome.message ?? 'the server refused this operation',
    );
  }

  await outbox.markSent(db, applied);
  return { pushed: applied.length, conflicts, rejected };
}

/**
 * One full cycle.
 *
 * Pull first, then push: sending first would have the device immediately pull
 * back its own writes and briefly render stale values over fresh ones.
 */
export async function synchronise(db: Database, api: ApiClient): Promise<SyncReport> {
  const report: SyncReport = { pulled: 0, pushed: 0, conflicts: 0, rejected: 0, offline: false };

  try {
    report.pulled = await pull(db, api);
    const pushed = await push(db, api);
    report.pushed = pushed.pushed;
    report.conflicts = pushed.conflicts;
    report.rejected = pushed.rejected;

    // Pull again when the push changed anything.
    //
    // The push is what makes the server decide: a recorded payment settles an
    // invoice, a marked attendance burns a credit. Those answers exist only
    // after the push, and the pull above already happened — so without this
    // the trainer taps "Mark as paid", the queue drains, and the invoice sits
    // there looking unpaid until the next interval. Long enough to tap it
    // again.
    if (pushed.pushed > 0) {
      report.pulled += await pull(db, api);
    }
  } catch (error) {
    if (error instanceof NetworkError) {
      // Being offline is the normal case this app is built for, not a failure
      // worth showing anyone.
      report.offline = true;
      return report;
    }
    report.error = error instanceof Error ? error.message : String(error);
    report.cause = error;
  }
  return report;
}

/** Forgets the cursor, so the next pull re-mirrors everything. */
export async function resetCursor(db: Database): Promise<void> {
  await setMeta(db, CURSOR_KEY, '');
}
