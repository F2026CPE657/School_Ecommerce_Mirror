import { Pool } from 'pg';

import { requireEnv } from './config.ts';

// Shared PostgreSQL connection pool, the Db interface the services use, and
// the transaction helper (withTransaction).
// No SRS functional requirement (database, SRS §3.4; env configuration,
// SRS §3.5, docs/srs.md).

/**
 * The slice of `pg.Pool` the routes actually use.
 *
 * Depending on this instead of `Pool` lets tests hand a service's `createApp` a
 * plain object, so they can exercise the "database is down" path without a
 * database.
 */
export interface Db {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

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
 * throws, so a failed request leaves no partial state (SRS v1.2 §3.4,
 * §3.6.1). Isolation is READ COMMITTED (PostgreSQL's default); callers take
 * explicit row locks where they need them. Used by Cart (guest cart + first
 * line, merge) and Checkout (confirm, status change).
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

/** Which database connection a service makes (SDD v1.2 §2.3). */
export interface PoolOptions {
  /**
   * The service's schema (auth, search, cart, checkout). Every connection's
   * search_path is set to it, then public (where extensions such as pg_trgm
   * live), so the service's own tables are reached unqualified.
   */
  schema?: string;
  /**
   * The environment variable holding the service's connection string
   * (AUTH_DB_URL, SEARCH_DB_URL, CART_DB_URL, CHECKOUT_DB_URL).
   */
  urlEnv?: string;
}

/**
 * Connection settings come from the service's own connection-string variable
 * (`urlEnv`, e.g. CART_DB_URL) when it is set; otherwise from the standard PG*
 * environment variables (or a .env file). In the fallback, PGHOST, PGUSER,
 * PGPASSWORD, and PGDATABASE are required, with no built-in default, so a
 * missing credential stops the service at startup (SDD v1.2 §2.3); PGPORT
 * defaults to 5432.
 */
export function createPool({ schema, urlEnv }: PoolOptions = {}): Pool {
  if (schema !== undefined && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  const url = urlEnv ? process.env[urlEnv] : undefined;
  const connection = url
    ? { connectionString: url }
    : {
        host: requireEnv('PGHOST'),
        port: Number(process.env.PGPORT || 5432),
        user: requireEnv('PGUSER'),
        password: requireEnv('PGPASSWORD'),
        database: requireEnv('PGDATABASE'),
      };
  const pool = new Pool({
    ...connection,
    // A connection-string "options" parameter, if given, takes precedence.
    ...(schema ? { options: `-c search_path=${schema},public` } : {}),
    // Fail fast so /ready answers "down" promptly instead of hanging.
    connectionTimeoutMillis: 2_000,
  });

  // An idle pooled connection can die on its own (e.g. postgres restarts).
  // pg reports that as an 'error' event, and an unhandled 'error' event
  // crashes the process. Log it instead: the pool drops the dead connection,
  // opens a new one on the next query, and /ready reports "down" until the
  // database is back.
  pool.on('error', (err) => {
    console.error('idle database connection failed:', err.message);
  });

  return pool;
}
