import { Pool } from 'pg';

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
export function createPool(connectionString?: string): Pool {
  const pool = new Pool({
    connectionString,
    host: process.env.PGHOST ?? 'postgres',
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'devuser',
    password: process.env.PGPASSWORD ?? 'devpassword',
    database: process.env.PGDATABASE ?? 'devdb',
    // Fail fast so /ready answers "down" promptly instead of hanging.
    connectionTimeoutMillis: 2_000,
  });
  // An idle connection the server drops (postgres restart, network blip,
  // `npm run db:reset`) is reported here. The pool has already discarded it
  // and opens a new one on the next query; without a listener, Node treats
  // the event as an uncaught exception and the whole service crashes.
  pool.on('error', (err) => {
    console.error('database: idle connection lost (the pool will reconnect):', err.message);
  });
  return pool;
}
