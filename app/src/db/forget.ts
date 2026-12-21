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
    // Cursors, the signed-in account and anything else keyed to the practice:
    // its set-up wizard's queue and answers, and its checklist.
    await db.execute(
      "DELETE FROM meta WHERE key LIKE 'sync.%' OR key LIKE 'auth.%' OR key LIKE 'onboarding.%' OR key LIKE 'setup.%'",
    );
  });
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
