import { MemoryDatabase } from './support';
import { forgetPractice, forgetWhenQuiet } from '@/db/forget';
import { SYNC_TABLES } from '@/db/schema';
import { getMeta, setMeta } from '@/db/types';
import * as outbox from '@/sync/outbox';
import { newId } from '@/lib/id';

describe('forgetting a deleted practice', () => {
  it('leaves no record of it on the device, but keeps the device preferences', async () => {
    const db = new MemoryDatabase();
    await db.execute('INSERT INTO clients (id, full_name) VALUES (?, ?)', [newId(), 'Dana']);
    await outbox.enqueue(db, newId(), 'attendance.mark', {});
    await setMeta(db, 'sync.cursor', 'abc');
    await setMeta(db, 'auth.account', '{"email":"sam@x"}');
    await setMeta(db, 'ui.prefs', '{"locale":"ar"}');

    await forgetPractice(db);

    for (const table of [...SYNC_TABLES, 'outbox']) {
      const row = await db.selectOne<{ n: number }>(`SELECT count(*) AS n FROM ${table}`);
      expect([table, row?.n]).toEqual([table, 0]);
    }
    expect(await getMeta(db, 'sync.cursor')).toBeNull();
    expect(await getMeta(db, 'auth.account')).toBeNull();
    expect(await getMeta(db, 'ui.prefs')).toBe('{"locale":"ar"}');
    db.close();
  });
});

describe('signing out while a sync is running', () => {
  const count = async (db: MemoryDatabase) => (await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM clients'))?.n;
  const lateRow = (db: MemoryDatabase) => db.execute('INSERT INTO clients (id, full_name) VALUES (?, ?)', [newId(), 'Dana']);

  it('waits for it, so the page it was writing goes too', async () => {
    const db = new MemoryDatabase();
    const sync = new Promise((resolve) => setTimeout(resolve, 10)).then(() => lateRow(db));
    await forgetWhenQuiet(db, sync, () => false);
    expect(await count(db)).toBe(0);
    db.close();
  });

  it('does not hang on a dead network, and clears again when the request lands', async () => {
    const db = new MemoryDatabase();
    let land = () => {};
    const sync = new Promise<void>((resolve) => { land = resolve; }).then(() => lateRow(db));
    await forgetWhenQuiet(db, sync, () => false, 5);
    land();
    await sync;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await count(db)).toBe(0);
    db.close();
  });

  it('leaves the rows of whoever signed in meanwhile', async () => {
    const db = new MemoryDatabase();
    let land = () => {};
    const sync = new Promise<void>((resolve) => { land = resolve; }).then(() => lateRow(db));
    await forgetWhenQuiet(db, sync, () => true, 5);
    land();
    await sync;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await count(db)).toBe(1);
    db.close();
  });
});
