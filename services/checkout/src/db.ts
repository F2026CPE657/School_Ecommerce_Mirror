import type { Db } from '@ecommerce/shared';

/** One pooled connection, checked out for the length of a transaction. */
export interface DbClient extends Db {
  release(err?: Error | boolean): void;
}

/**
 * A database that can also hand out a dedicated connection, which a
 * transaction needs. `pg.Pool` satisfies this; tests supply PGlite.
 */
export interface TransactionalDb extends Db {
  connect(): Promise<DbClient>;
}

/**
 * Runs `work` inside BEGIN ... COMMIT on one connection, rolling back if it
 * throws. ICD §4.3: placing an order is all-or-nothing.
 */
export async function withTransaction<T>(db: TransactionalDb, work: (tx: Db) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    client.release();
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (rollbackErr) {
      // The connection is in an unknown state; tell the pool to discard it.
      client.release(rollbackErr instanceof Error ? rollbackErr : true);
    }
    throw err;
  }
}

/** Connection-level failure codes: the database is down or unreachable. */
const UNAVAILABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P03']);

/**
 * True when `err` means the database could not be reached, as opposed to a
 * bad query. These answer 503 SERVICE_UNAVAILABLE so the client may retry.
 */
export function isDatabaseUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && (UNAVAILABLE_CODES.has(code) || code.startsWith('08'))) return true;
  return /ECONNREFUSED|Connection terminated|timeout exceeded when trying to connect/i.test(err.message);
}
