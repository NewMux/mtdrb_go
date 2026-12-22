/**
 * The database interface and the helpers that only need SQL.
 *
 * Kept apart from the expo-sqlite driver on purpose: everything that speaks to
 * the database — the sync engine, the outbox, every action — depends on this
 * file and not on the platform. That is what lets the offline logic be tested
 * against a real SQLite in Node rather than mocked, which is the difference
 * between testing the queries and testing a fake.
 */

export type Row = Record<string, unknown>;

export interface Database {
  execute(sql: string, params?: unknown[]): Promise<void>;
  select<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  selectOne<T = Row>(sql: string, params?: unknown[]): Promise<T | null>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** Reads a device-local setting. */
export async function getMeta(db: Database, key: string): Promise<string | null> {
  const row = await db.selectOne<{ value: string }>(
    'SELECT value FROM meta WHERE key = ?',
    [key],
  );
  return row?.value ?? null;
}

/** Writes a device-local setting. */
export async function setMeta(db: Database, key: string, value: string): Promise<void> {
  await db.execute(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

/**
 * The device could not read or write its own copy: the disk is full, the
 * file is locked or damaged, or a query of ours is wrong. The driver's words
 * ("database or disk is full (code 13)") are for the log; `describeError`
 * tells the trainer what it means for them.
 */
export class StorageError extends Error {
  override readonly cause: unknown;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'StorageError';
    this.cause = cause;
  }
}

/**
 * Any driver, with its failures named as ours. Something thrown by the work
 * inside a transaction is that work's own and passes through as it was.
 */
export function guarded(db: Database): Database {
  const own = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (cause) {
      throw new StorageError(cause);
    }
  };
  return {
    execute: async (sql, params) => own(db.execute(sql, params)),
    select: async (sql, params) => own(db.select(sql, params)),
    selectOne: async (sql, params) => own(db.selectOne(sql, params)),
    transaction: async <T>(fn: () => Promise<T>): Promise<T> => {
      let inside: { cause: unknown } | null = null;
      try {
        return await db.transaction(async () => {
          try {
            return await fn();
          } catch (cause) {
            inside = { cause };
            throw cause;
          }
        });
      } catch (cause) {
        const failed = inside as { cause: unknown } | null;
        throw failed ? failed.cause : new StorageError(cause);
      }
    },
  };
}
