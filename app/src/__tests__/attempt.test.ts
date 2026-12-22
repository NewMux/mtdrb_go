import { ApiError, NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { guarded, StorageError } from '@/db/types';
import { i18nFor } from '@/i18n';
import { attempt, oneAtATime, withRead, type FailedReads } from '@/lib/attempt';
import { MemoryDatabase } from './support';

/** A failure is said, never thrown past the button, and never leaves it stuck. */
describe('doing something that may fail', () => {
  const reporter = () => {
    const said: string[] = [];
    return { said, clear: () => { said.push('clear'); }, fail: (cause: unknown) => { said.push((cause as Error).message); } };
  };

  it('clears the last failure first, and says a new one', async () => {
    const r = reporter();
    expect(await attempt(async () => undefined, r)).toBe(true);
    expect(await attempt(async () => { throw new Error('late'); }, r)).toBe(false);
    // Thrown before the first await, which a bare `void work()` would lose too.
    expect(await attempt(() => { throw new Error('early'); }, r)).toBe(false);
    expect(r.said).toEqual(['clear', 'clear', 'late', 'clear', 'early']);
  });

  it('says nothing when the share sheet was closed without sending', async () => {
    const r = reporter();
    expect(await attempt(async () => { throw Object.assign(new Error('Share canceled'), { name: 'AbortError' }); }, r)).toBe(false);
    expect(r.said).toEqual(['clear']);
  });

  it('lets one press through at a time, and frees the button after a failure', async () => {
    const busy: boolean[] = [];
    const run = oneAtATime((b) => { busy.push(b); });
    let finish = (_: boolean) => {};
    const first = run(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const again = jest.fn(async () => true);
    expect(await run(again)).toBe(false);
    expect(again).not.toHaveBeenCalled();
    finish(true);
    expect(await first).toBe(true);
    await expect(run(async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await run(again)).toBe(true);
    expect(busy).toEqual([true, false, true, false, true, false]);
  });

  it('remembers what could not be read, and is the same map when nothing changed', () => {
    const none: FailedReads = new Map();
    const retry = () => {};
    expect(withRead(none, 'a', null)).toBe(none);
    const one = withRead(none, 'a', retry);
    expect([...one]).toEqual([['a', retry]]);
    expect(withRead(one, 'a', retry)).toBe(one);
    expect(withRead(one, 'a', null).size).toBe(0);
    expect(none.size).toBe(0);
  });
});

describe('the device\'s own database failing', () => {
  let memory: MemoryDatabase;
  beforeEach(() => { memory = new MemoryDatabase(); });
  afterEach(() => { memory.close(); });

  it('is named as ours, whichever call it was', async () => {
    const db = guarded(memory);
    await expect(db.execute('INSERT INTO nowhere VALUES (1)')).rejects.toBeInstanceOf(StorageError);
    await expect(db.select('SELECT * FROM nowhere')).rejects.toBeInstanceOf(StorageError);
    await expect(db.selectOne('SELECT * FROM nowhere')).rejects.toBeInstanceOf(StorageError);
    await expect(db.transaction(() => db.execute('INSERT INTO nowhere VALUES (1)'))).rejects.toBeInstanceOf(StorageError);
    expect(await db.selectOne('SELECT 1 AS one')).toEqual({ one: 1 });
  });

  it('is told apart from a refusal thrown by the work inside a transaction', async () => {
    const db = guarded(memory);
    const refusal = new Error('A session needs a client.');
    await expect(db.transaction(async () => {
      await db.execute(`INSERT INTO meta (key, value) VALUES ('k', 'v')`);
      throw refusal;
    })).rejects.toBe(refusal);
    // And the work before it was undone.
    expect(await db.selectOne(`SELECT value FROM meta WHERE key = 'k'`)).toBeNull();
  });
});

describe('a failure in the trainer\'s words', () => {
  const en = i18nFor('en', 'latn');
  const ar = i18nFor('ar', 'latn');

  it('never shows what a library or a bug had to say', () => {
    const library = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    for (const cause of [new TypeError('undefined is not a function'), library, 'text', null]) {
      expect(describeError(cause, en)).toBe(en.t('common.somethingWrong'));
      expect(describeError(cause, ar)).toBe(ar.t('common.somethingWrong'));
    }
    expect(describeError(new StorageError(new Error('database or disk is full')), en)).toBe(en.t('errors.device'));
    expect(describeError(new StorageError(new Error('database or disk is full')), ar)).toBe(ar.t('errors.device'));
  });

  it('shows our own sentence, and calls no signal no signal', () => {
    expect(describeError(new Error('A session needs a client.'), en)).toBe('A session needs a client.');
    expect(describeError(new NetworkError('x'), en)).toBe(en.t('errors.offline'));
    expect(describeError(new ApiError(429, 'rate_limited', 'slow down'), en)).toBe(en.t('errors.rateLimited'));
  });
});
