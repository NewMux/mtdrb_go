/**
 * Removes a deleted practice from this device.
 *
 * Signing out deliberately keeps the local mirror, because unsent work in the
 * outbox is real work. Deleting the account is the opposite case: the server
 * has stopped accepting anything from it and will erase it, and a phone that
 * went on holding its clients' names, health answers and measurements would
 * make "delete" a lie. Device preferences — language, theme — are not the
 * practice's and stay.
 */

import { SYNC_TABLES } from './schema';
import type { Database } from './types';

export async function forgetPractice(db: Database): Promise<void> {
  await db.transaction(async () => {
    for (const table of SYNC_TABLES) await db.execute(`DELETE FROM ${table}`);
    await db.execute('DELETE FROM outbox');
    // The pictures themselves are swept by whoever called (features/photos).
    await db.execute('DELETE FROM photo_queue');
    // Cursors, the signed-in account and anything else keyed to the practice:
    // its set-up wizard's queue and answers, and its checklist.
    await db.execute(
      "DELETE FROM meta WHERE key LIKE 'sync.%' OR key LIKE 'auth.%' OR key LIKE 'onboarding.%' OR key LIKE 'setup.%'",
    );
  });
}

/** What is only ever about one client. Their invoices, payments, packages, credits and attendance are the books'. */
const ABOUT_A_CLIENT = [
  'biometric_entries', 'progress_photos', 'photo_queue', 'client_goals', 'client_notes', 'client_injuries',
  'parq_responses', 'waiver_signatures', 'program_assignments', 'recurring_invoices',
];

/**
 * Forgets an erased client, as the server has (internal/erasure).
 *
 * Changes still queued about them go too: the server would refuse them, and
 * the sync screen would name the person it had just forgotten. A payment or
 * an attendance mark is a fact for the books and is still sent, without the
 * words typed beside it.
 *
 * Runs inside the caller's transaction, if it has one.
 */
export async function forgetClient(db: Database, clientId: string): Promise<void> {
  const workouts = 'SELECT id FROM workout_sessions WHERE client_id = ?1';
  await db.execute(
    `UPDATE outbox SET data = json_set(data, '$.notes', '')
      WHERE type = 'attendance.mark'
        AND json_extract(data, '$.attendee_id') IN (SELECT id FROM session_attendees WHERE client_id = ?1)`, [clientId]);
  await db.execute(
    `UPDATE outbox SET data = json_set(data, '$.notes', '', '$.reference', '')
      WHERE type = 'payment.record'
        AND json_extract(data, '$.invoice_id') IN (SELECT id FROM invoices WHERE client_id = ?1)`, [clientId]);
  await db.execute(
    `DELETE FROM outbox
      WHERE json_extract(data, '$.client_id') = ?1
         OR (type = 'client.create' AND json_extract(data, '$.id') = ?1)
         OR json_extract(data, '$.workout_id') IN (${workouts})
         OR (type = 'goal.status' AND json_extract(data, '$.goal_id') IN (SELECT id FROM client_goals WHERE client_id = ?1))
         OR (type = 'injury.status' AND json_extract(data, '$.injury_id') IN (SELECT id FROM client_injuries WHERE client_id = ?1))
         OR (type IN ('recurring_invoice.pause', 'recurring_invoice.delete')
             AND json_extract(data, '$.id') IN (SELECT id FROM recurring_invoices WHERE client_id = ?1))`,
    [clientId]);
  await db.execute(`DELETE FROM set_logs WHERE workout_session_id IN (${workouts})`, [clientId]);
  await db.execute(`DELETE FROM workout_exercises WHERE workout_session_id IN (${workouts})`, [clientId]);
  await db.execute('DELETE FROM workout_sessions WHERE client_id = ?1', [clientId]);
  for (const table of ABOUT_A_CLIENT) await db.execute(`DELETE FROM ${table} WHERE client_id = ?1`, [clientId]);
}

/**
 * Forgets the practice around a sync that may still be running.
 *
 * It waits for the sync first, because a page of rows written after the
 * clearing would put the practice's clients back. The wait is bounded: on a
 * dead network a request can hang for a minute, and signing out must not. A
 * sync that outlives it is cleaned up after when it lands, unless someone has
 * signed in by then and the rows are theirs.
 */
export async function forgetWhenQuiet(
  db: Database, running: Promise<unknown>, signedIn: () => boolean, waitMs = 3000,
): Promise<void> {
  let settled = false;
  const landed = running.then(() => undefined, () => undefined).then(() => { settled = true; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([landed, new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
  await forgetPractice(db);
  if (!settled) void landed.then(() => (signedIn() ? undefined : forgetPractice(db)));
}
