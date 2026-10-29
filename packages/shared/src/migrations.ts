import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isDatabaseUnavailable } from './errors.ts';

// Versioned up/down schema migrations, one schema per service (SRS §3.4,
// §3.6.4; SDD §2.3, §3.3; STP TC-MAINT-002). Each service keeps its scripts in
// services/<service>/migrations as NNN_name.up.sql / NNN_name.down.sql and
// applies them to its own schema (auth, search, cart, checkout); the versions
// applied are recorded in <schema>.schema_migrations. No SRS functional
// requirement.

/** A connection that can run a script of several statements. */
export interface MigrationClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  /**
   * Runs a multi-statement script (PGlite's `exec`). Without it the script
   * goes through `query` with no parameters, which node-postgres sends as a
   * simple query, so several statements are allowed.
   */
  exec?(sql: string): Promise<unknown>;
}

/**
 * Where migrations run: a `pg.Pool` (a dedicated connection is checked out,
 * since transactions and the advisory lock need one), or a single connection
 * such as PGlite in the tests.
 */
export interface MigrationTarget extends MigrationClient {
  connect?(): Promise<MigrationClient & { release(err?: Error | boolean): void }>;
}

export interface MigrationOptions {
  /** The service's schema; created if missing. Lower-case letters, digits, and _. */
  schema: string;
  /** The directory holding NNN_name.up.sql / NNN_name.down.sql. */
  dir: string;
  /** 'up' (default) applies every pending migration; 'down' rolls back the latest `steps`. */
  direction?: 'up' | 'down';
  /** For 'down': how many applied migrations to roll back (default 1). */
  steps?: number;
}

export interface Migration {
  version: number;
  name: string;
  up: string;
  down: string;
}

export interface MigrationResult {
  /** The migrations applied (up) or rolled back (down), in the order run, as "NNN_name". */
  ran: string[];
}

const FILE_PATTERN = /^(\d+)_([A-Za-z0-9_-]+)\.(up|down)\.sql$/;
const SCHEMA_PATTERN = /^[a-z_][a-z0-9_]*$/;

/**
 * Reads the migrations in `dir`, ordered by version. Every version needs both
 * an .up.sql and a .down.sql file, and versions must be unique.
 */
export async function loadMigrations(dir: string): Promise<Migration[]> {
  const found = new Map<number, { name: string; up?: string; down?: string }>();
  for (const file of (await readdir(dir)).sort()) {
    const match = FILE_PATTERN.exec(file);
    if (!match) continue;
    const [, digits, name, kind] = match as unknown as [string, string, string, 'up' | 'down'];
    const version = Number(digits);
    const entry = found.get(version) ?? { name };
    if (entry.name !== name) throw new Error(`migration ${version} has two names: ${entry.name} and ${name}`);
    entry[kind] = await readFile(join(dir, file), 'utf8');
    found.set(version, entry);
  }
  return [...found.entries()]
    .sort(([a], [b]) => a - b)
    .map(([version, { name, up, down }]) => {
      if (up === undefined || down === undefined) {
        throw new Error(`migration ${label({ version, name })} needs both an .up.sql and a .down.sql file`);
      }
      return { version, name, up, down };
    });
}

/**
 * Brings `schema` up to date with the scripts in `dir` (or, with direction
 * 'down', rolls back the latest `steps`). Creates the schema and its
 * schema_migrations table if needed. Each migration runs in its own
 * transaction with search_path set to the schema alone, so an unqualified
 * name always means the service's own object (extension objects in public,
 * such as pg_trgm's gin_trgm_ops, are written public.<name>), and is recorded in the same transaction, so a
 * failed script changes nothing. An advisory lock keyed by the schema lets
 * several replicas start at once: one applies, the others wait and then find
 * nothing to do. Safe to re-run.
 */
export async function runMigrations(target: MigrationTarget, options: MigrationOptions): Promise<MigrationResult> {
  const { schema, dir, direction = 'up', steps = 1 } = options;
  if (!SCHEMA_PATTERN.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  if (direction === 'down' && (!Number.isInteger(steps) || steps < 1)) throw new Error(`invalid steps: ${steps}`);
  const migrations = await loadMigrations(dir);

  const pooled = target.connect ? await target.connect() : undefined;
  const client: MigrationClient = pooled ?? target;
  const lockKey = `schema_migrations:${schema}`;
  let failed = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${schema}.schema_migrations (
           version INTEGER PRIMARY KEY,
           name TEXT NOT NULL,
           applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
         )`,
      );
      const { rows } = await client.query(`SELECT version FROM ${schema}.schema_migrations ORDER BY version`);
      const applied = new Set((rows as { version: number }[]).map((r) => r.version));

      const ran: string[] = [];
      if (direction === 'up') {
        for (const m of migrations.filter((m) => !applied.has(m.version))) {
          await inTransaction(client, schema, m.up, `INSERT INTO ${schema}.schema_migrations (version, name) VALUES ($1, $2)`, [
            m.version,
            m.name,
          ]);
          ran.push(label(m));
        }
      } else {
        const byVersion = new Map(migrations.map((m) => [m.version, m]));
        const latest = [...applied].sort((a, b) => b - a).slice(0, steps);
        for (const version of latest) {
          const m = byVersion.get(version);
          if (!m) throw new Error(`cannot roll back ${schema} migration ${version}: no script for it in ${dir}`);
          await inTransaction(client, schema, m.down, `DELETE FROM ${schema}.schema_migrations WHERE version = $1`, [
            m.version,
          ]);
          ran.push(label(m));
        }
      }
      return { ran };
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    // After a failure the connection may still hold the lock or be broken;
    // tell the pool to discard it rather than reuse it.
    pooled?.release(failed);
  }
}

/**
 * `runMigrations` for a service starting up: retries while the database is
 * unreachable (it may still be starting), up to `attempts` times, `delayMs`
 * apart, then throws. Logs what it applied.
 */
export async function migrateOnStartup(
  target: MigrationTarget,
  options: Omit<MigrationOptions, 'direction' | 'steps'>,
  { attempts = 30, delayMs = 2_000 }: { attempts?: number; delayMs?: number } = {},
): Promise<MigrationResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await runMigrations(target, options);
      console.log(
        result.ran.length > 0
          ? `${options.schema}: applied migrations ${result.ran.join(', ')}`
          : `${options.schema}: schema is up to date`,
      );
      return result;
    } catch (err) {
      if (attempt >= attempts || !isDatabaseUnavailable(err)) throw err;
      console.error(`${options.schema}: database not reachable for migrations (attempt ${attempt}/${attempts}); retrying`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function inTransaction(
  client: MigrationClient,
  schema: string,
  script: string,
  record: string,
  values: unknown[],
): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL search_path TO ${schema}`);
    await (client.exec ? client.exec(script) : client.query(script));
    await client.query(record, values);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

function label(m: Pick<Migration, 'version' | 'name'>): string {
  return `${String(m.version).padStart(3, '0')}_${m.name}`;
}
