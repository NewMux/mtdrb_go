/**
 * Whose practice this device's local data belongs to.
 *
 * The mirror, the outbox and the sync cursor are one practice's. Signing out
 * keeps them, on purpose: unsent work in the outbox is real work, and the
 * same trainer signing back in should find it waiting. But nothing used to
 * check who signed in next. A different trainer on the same phone (or the
 * same trainer opening a second practice) saw the last practice's clients,
 * invoices and notes; that practice's queued operations were pushed under the
 * new account's token and created in the wrong books; and the pull resumed
 * from the old cursor — positions in one global sequence — so the new
 * practice's older rows were never fetched at all.
 *
 * So the device remembers the tenant its data belongs to, and an account from
 * any other tenant gets a clean device. Unsent work is never thrown away
 * silently: the trainer is told how much and asked first.
 */

import { pendingSetup } from '@/features/onboarding';
import { forgetPractice } from './forget';
import { SYNC_TABLES } from './schema';
import { getMeta, setMeta, type Database } from './types';

/** The tenant (and the email, to name it to a person) the data is for. */
export const OWNER_KEY = 'auth.owner';
/** Where the signed-in account is kept; read for devices from before OWNER_KEY. */
const ACCOUNT_KEY = 'auth.account';

export interface DeviceOwner {
  tenant_id: string;
  email: string | null;
}

/**
 * The account is from another practice, and this device holds work for the
 * last one that was never sent. Thrown rather than discarded, so the screen
 * can ask.
 */
export class UnsentWorkError extends Error {
  constructor(readonly count: number, readonly previousEmail: string | null) {
    super(`${count} change${count === 1 ? '' : 's'} from another practice ${count === 1 ? 'has' : 'have'} not been sent`);
    this.name = 'UnsentWorkError';
  }
}

function parse(raw: string | null): DeviceOwner | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<DeviceOwner>;
    return value.tenant_id ? { tenant_id: value.tenant_id, email: value.email ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * The practice this device's data belongs to, or null when nothing says.
 *
 * A device from before this file has no owner key, but if an account is still
 * signed in its data is that account's practice.
 */
export async function deviceOwner(db: Database): Promise<DeviceOwner | null> {
  return parse(await getMeta(db, OWNER_KEY)) ?? parse(await getMeta(db, ACCOUNT_KEY));
}

async function remember(db: Database, account: { tenant_id: string; email: string }): Promise<void> {
  await setMeta(db, OWNER_KEY, JSON.stringify({ tenant_id: account.tenant_id, email: account.email }));
}

/**
 * Work this device holds that the server has not taken: operations in the
 * outbox, waiting or refused, and settings changed without signal, which wait
 * in a queue of their own (src/features/onboarding).
 */
export async function unsentCount(db: Database): Promise<number> {
  const row = await db.selectOne<{ n: number }>('SELECT (SELECT count(*) FROM outbox) + (SELECT count(*) FROM photo_queue) AS n');
  return (row?.n ?? 0) + (await pendingSetup(db)).length;
}

/** Whether the device holds anything of a practice at all. */
async function holdsData(db: Database): Promise<boolean> {
  if (await unsentCount(db) > 0) return true;
  if (await getMeta(db, 'sync.cursor')) return true;
  for (const table of SYNC_TABLES) {
    if (await db.selectOne(`SELECT 1 AS present FROM ${table} LIMIT 1`)) return true;
  }
  return false;
}

/**
 * Makes the device the signed-in account's, before anything syncs.
 *
 * - The same practice keeps everything: mirror, outbox and cursor.
 * - Another practice, or data nobody can vouch for, gets a clean device, so
 *   the next pull starts from the beginning.
 * - If that would drop unsent work, UnsentWorkError says how much, unless the
 *   trainer has already agreed (`discardUnsent`).
 *
 * Returns whether the device was wiped.
 */
export async function claimDevice(
  db: Database,
  account: { tenant_id: string; email: string },
  { discardUnsent = false }: { discardUnsent?: boolean } = {},
): Promise<'kept' | 'wiped'> {
  const owner = await deviceOwner(db);
  if (owner?.tenant_id === account.tenant_id) {
    await remember(db, account);
    return 'kept';
  }
  if (!owner && !(await holdsData(db))) {
    await remember(db, account);
    return 'kept';
  }

  const unsent = await unsentCount(db);
  if (unsent > 0 && !discardUnsent) throw new UnsentWorkError(unsent, owner?.email ?? null);

  await forgetPractice(db);
  await remember(db, account);
  return 'wiped';
}

/**
 * Asks before a sign-up, which always starts a new practice.
 *
 * A new account can never be the owner of what the device holds, so any
 * unsent work here would be dropped by claimDevice. Asked before the account
 * is created, not after: once the server has made it, the trainer's "yes,
 * discard" would send the same sign-up again and be refused as an email
 * already taken.
 */
export async function checkNewPractice(
  db: Database,
  { discardUnsent = false }: { discardUnsent?: boolean } = {},
): Promise<void> {
  const unsent = await unsentCount(db);
  if (unsent > 0 && !discardUnsent) throw new UnsentWorkError(unsent, (await deviceOwner(db))?.email ?? null);
}

/**
 * Records the owner for a device already signed in when this shipped, whose
 * data is by definition the signed-in account's. Never wipes.
 */
export async function adoptDevice(db: Database, account: { tenant_id: string; email: string }): Promise<void> {
  if (!parse(await getMeta(db, OWNER_KEY))) await remember(db, account);
}
