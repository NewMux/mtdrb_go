import { MemoryDatabase, stubFetch, memoryTokens } from './support';
import { ApiClient } from '@/api/client';
import { migrate, pendingResync, requestResync } from '@/db/migrate';
import { SCHEMA_VERSION, type SchemaUpgrade } from '@/db/schema';
import { getMeta } from '@/db/types';
import { pull } from '@/sync/engine';
import type { PullResult } from '@/api/types';

/**
 * A device keeps its database across app releases, so every schema change has
 * to reach one that already synced. Pull drops columns the device does not
 * know and the device's cursor is past its old rows, so without a resync a new
 * column would fill in only as each row next changed — possibly never.
 */
describe('local schema upgrades', () => {
  const addGoals: SchemaUpgrade = {
    version: 2,
    statements: [`ALTER TABLE clients ADD COLUMN goals TEXT`],
    resync: ['clients'],
  };

  const api = (handler: (url: string) => PullResult) => {
    const seen: string[] = [];
    const { fetch } = stubFetch((url) => { seen.push(url); return { status: 200, body: handler(url) }; });
    return { seen, client: new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch }) };
  };

  it('stamps a fresh device at the current version', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    expect(await migrate(db)).toBe(SCHEMA_VERSION);
    const row = await db.selectOne<{ user_version: number }>('PRAGMA user_version');
    expect(row?.user_version).toBe(SCHEMA_VERSION);
    // Every table the pull loop writes into exists.
    for (const table of ['settings', 'locations', 'package_offers']) {
      expect(await db.selectOne(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [table])).not.toBeNull();
    }
    db.close();
  });

  it('runs an upgrade once, and asks for its collections again', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    await db.execute(`INSERT INTO clients (id, full_name) VALUES ('c1', 'Dana Rivers')`);

    expect(await migrate(db, [addGoals])).toBe(2);
    expect(await pendingResync(db)).toEqual(['clients']);

    // Running again is a no-op rather than a duplicate-column error.
    expect(await migrate(db, [addGoals])).toBe(2);

    const { seen, client } = api(() => ({
      cursor: 'cursor-2', has_more: false, server_time: '',
      changes: [{ collection: 'clients', rows: [{ id: 'c1', full_name: 'Dana Rivers', goals: 'Deadlift 140' }] }],
    }));

    await pull(db, client);
    expect(seen[0]).toContain('reset=clients');
    expect(await pendingResync(db)).toEqual([]);
    const dana = await db.selectOne<{ goals: string }>(`SELECT goals FROM clients WHERE id = 'c1'`);
    expect(dana?.goals).toBe('Deadlift 140');

    // The reset is spent: the next pull resumes from the cursor.
    await pull(db, client);
    expect(seen[1]).not.toContain('reset=');
    db.close();
  });

  /**
   * The redesigned app added programs.structure with a bare ALTER on every
   * launch and never pulled programmes again, so a device that had synced them
   * kept a null structure — read as "no blocks", and saved back over the
   * server's programme on the next edit.
   */
  it('brings a pre-versioning device with the structure column up without an error, and re-pulls programmes', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    await db.execute(`ALTER TABLE programs ADD COLUMN structure TEXT`);
    await db.execute(`INSERT INTO programs (id, name) VALUES ('p1', 'Strength Base')`);
    await db.execute(`INSERT INTO meta (key, value) VALUES ('sync.cursor', 'old-cursor')`);

    expect(await migrate(db)).toBe(SCHEMA_VERSION);
    const resync = await pendingResync(db);
    expect(resync).toEqual(expect.arrayContaining(['programs', 'settings', 'sessions', 'locations', 'package_offers']));

    const structure = { blocks: [{ id: 'b1', name: 'Block 1', days: [] }] };
    const { seen, client } = api(() => ({
      cursor: 'new-cursor', has_more: false, server_time: '',
      changes: [{ collection: 'programs', rows: [{ id: 'p1', name: 'Strength Base', structure }] }],
    }));
    await pull(db, client);

    const query = new URL(seen[0]!).searchParams;
    expect(query.get('cursor')).toBe('old-cursor');
    expect(query.get('reset')?.split(',')).toEqual(expect.arrayContaining(['programs']));
    const p1 = await db.selectOne<{ structure: string }>(`SELECT structure FROM programs WHERE id = 'p1'`);
    expect(JSON.parse(p1!.structure)).toEqual(structure);
    db.close();
  });

  it('keeps the resync request when the page that answered it fails to apply', async () => {
    const db = new MemoryDatabase();
    await requestResync(db, ['programs']);
    await db.execute(`INSERT INTO meta (key, value) VALUES ('sync.cursor', 'old-cursor')`);

    // A row with no columns this device knows is skipped; a broken one throws
    // while the page is being written.
    const { client: broken } = api(() => ({
      cursor: 'new-cursor', has_more: false, server_time: '',
      changes: [{ collection: 'programs', rows: [{ id: 'p1', name: null as unknown as string }] }],
    }));
    await expect(pull(db, broken)).rejects.toThrow();
    expect(await pendingResync(db)).toEqual(['programs']);
    expect(await getMeta(db, 'sync.cursor')).toBe('old-cursor');

    const { seen, client } = api(() => ({ cursor: 'new-cursor', has_more: false, server_time: '', changes: [] }));
    await pull(db, client);
    expect(seen[0]).toContain('reset=programs');
    expect(await pendingResync(db)).toEqual([]);
    expect(await getMeta(db, 'sync.cursor')).toBe('new-cursor');
    db.close();
  });
});
