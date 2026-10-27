import { Pool } from 'pg';

// Shared PostgreSQL connection pool and the Db interface the services use.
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

/** A row of the `users` table (see .devcontainer/initdb.sql). */
export interface User {
  id: number;
  email: string;
  username: string;
  created_at: Date;
  updated_at: Date;
}

/**
 * Connection settings default to the postgres service in docker-compose.yml.
 * Override with the standard PG* environment variables (or a .env file), or
 * pass a connection string (postgres://user:pass@host:port/db), whose values
 * take precedence over those.
 */
export function createPool(): Pool {
  const pool = new Pool({
    host: process.env.PGHOST ?? 'postgres',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'devuser',
    password: process.env.PGPASSWORD ?? 'devpassword',
    database: process.env.PGDATABASE ?? 'devdb',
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
