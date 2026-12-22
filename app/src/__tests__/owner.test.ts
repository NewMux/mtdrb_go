import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { adoptDevice, checkNewPractice, claimDevice, deviceOwner, UnsentWorkError } from '@/db/owner';
import { getMeta, setMeta } from '@/db/types';
import { pull } from '@/sync/engine';
import * as outbox from '@/sync/outbox';
import { newId } from '@/lib/id';

/**
 * The local mirror, outbox and cursor are one practice's. A different
 * practice signing in on the same phone used to see the last one's clients,
 * push its queued work into the wrong books, and resume pulling from its
 * cursor — skipping the new practice's older rows for good.
 */
describe('whose data the device holds', () => {
  const sam = { tenant_id: 'tenant-sam', email: 'sam@example.com' };
  const lee = { tenant_id: 'tenant-lee', email: 'lee@example.com' };
  let db: MemoryDatabase;

  const practiceOnDevice = async () => {
    await db.execute(`INSERT INTO clients (id, full_name) VALUES ('c1', 'Dana Rivers')`);
    await setMeta(db, 'sync.cursor', 'sam-cursor');
  };

  beforeEach(() => { db = new MemoryDatabase(); });
  afterEach(() => { db.close(); });

  it('gives a fresh device to whoever signs in first', async () => {
    expect(await claimDevice(db, sam)).toBe('kept');
    expect(await deviceOwner(db)).toEqual(sam);
  });

  it('keeps everything for the same practice signing back in', async () => {
    await claimDevice(db, sam);
    await practiceOnDevice();
    await outbox.enqueue(db, newId(), 'attendance.mark', {});

    // A colleague in the same practice is the same books.
    expect(await claimDevice(db, { tenant_id: 'tenant-sam', email: 'alex@example.com' })).toBe('kept');
    expect(await db.selectOne(`SELECT id FROM clients WHERE id = 'c1'`)).not.toBeNull();
    expect(await outbox.counts(db)).toEqual({ pending: 1, failed: 0 });
    expect(await getMeta(db, 'sync.cursor')).toBe('sam-cursor');
  });

  it('clears the last practice for another one, so the pull starts from the beginning', async () => {
    await claimDevice(db, sam);
    await practiceOnDevice();
    await setMeta(db, 'ui.prefs', '{"theme":"dark"}');

    expect(await claimDevice(db, lee)).toBe('wiped');
    expect(await db.selectOne(`SELECT id FROM clients`)).toBeNull();
    expect(await getMeta(db, 'sync.cursor')).toBeNull();
    expect(await deviceOwner(db)).toEqual(lee);
    // The device's own preferences are not the practice's.
    expect(await getMeta(db, 'ui.prefs')).toBe('{"theme":"dark"}');

    const { fetch, calls } = stubFetch(() => ({ status: 200, body: { cursor: 'lee-cursor', has_more: false, server_time: '', changes: [] } }));
    await pull(db, new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }));
    expect(new URL(calls[0]!.url).searchParams.get('cursor')).toBeNull();
  });

  it('never sends one practice\'s unsent work under another, and asks before dropping it', async () => {
    await claimDevice(db, sam);
    await practiceOnDevice();
    await outbox.enqueue(db, newId(), 'payment.record', { amount_minor: 5000 });
    const refused = newId();
    await outbox.enqueue(db, refused, 'attendance.mark', {});
    await outbox.markFailed(db, refused, 'rejected', 'insufficient_credits', 'no credits');

    const attempt = claimDevice(db, lee);
    await expect(attempt).rejects.toBeInstanceOf(UnsentWorkError);
    await expect(claimDevice(db, lee)).rejects.toMatchObject({ count: 2, previousEmail: 'sam@example.com' });
    // Nothing was touched while the trainer decides.
    expect(await outbox.counts(db)).toEqual({ pending: 1, failed: 1 });
    expect(await deviceOwner(db)).toEqual(sam);

    expect(await claimDevice(db, lee, { discardUnsent: true })).toBe('wiped');
    expect(await outbox.counts(db)).toEqual({ pending: 0, failed: 0 });
  });

  it('treats data nobody can vouch for as another practice\'s', async () => {
    // Signed out before the device learned to remember its owner.
    await practiceOnDevice();
    await setMeta(db, 'auth.account', '');
    expect(await claimDevice(db, lee)).toBe('wiped');
    expect(await db.selectOne(`SELECT id FROM clients`)).toBeNull();
  });

  it('reads the owner of a device signed in before it learned to remember one', async () => {
    await practiceOnDevice();
    await setMeta(db, 'auth.account', JSON.stringify({ ...sam, user_id: 'u1', display_name: 'Sam', role: 'owner', currency: 'BHD' }));
    expect(await deviceOwner(db)).toEqual(sam);
    expect(await claimDevice(db, sam)).toBe('kept');

    const other = new MemoryDatabase();
    await adoptDevice(other, sam);
    expect(await deviceOwner(other)).toEqual(sam);
    await adoptDevice(other, lee);
    expect(await deviceOwner(other)).toEqual(sam);
    other.close();
  });
  it('asks before a sign-up rather than after the account exists', async () => {
    await claimDevice(db, sam);
    await practiceOnDevice();
    // Nothing unsent: a sign-up goes ahead, and claimDevice then clears Sam's mirror.
    await expect(checkNewPractice(db)).resolves.toBeUndefined();

    await outbox.enqueue(db, newId(), 'attendance.mark', {});
    // Asked before the server is called, so agreeing does not repeat a sign-up
    // the server already took and would refuse as an email in use.
    await expect(checkNewPractice(db)).rejects.toMatchObject({ count: 1, previousEmail: sam.email });
    await expect(checkNewPractice(db)).rejects.toBeInstanceOf(UnsentWorkError);
    await expect(checkNewPractice(db, { discardUnsent: true })).resolves.toBeUndefined();
    expect(await claimDevice(db, lee, { discardUnsent: true })).toBe('wiped');
  });
});
