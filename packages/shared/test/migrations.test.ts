import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadMigrations, migrateOnStartup, runMigrations } from '../src/migrations.ts';

// The versioned migration runner every service uses (SDD v1.2 §2.3). Covers
// STP v1.1 §13.x TC-MAINT-002 and, for the schema layout, part of TC-DB-005
// (docs/stp.md). Runs against PGlite (PostgreSQL compiled to WebAssembly,
// in-process), so no database server is needed.

let dir: string;
let db: PGlite;

async function write(files: Record<string, string>): Promise<void> {
  for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql);
}

async function tables(schema: string): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
    [schema],
  );
  return rows.map((r) => r.table_name);
}

async function versions(schema: string): Promise<number[]> {
  const { rows } = await db.query<{ version: number }>(`SELECT version FROM ${schema}.schema_migrations ORDER BY version`);
  return rows.map((r) => r.version);
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm');
}, 60_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'migrations-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// STP TC-MAINT-002 (SRS §3.6.4): Verify each service's schema changes are
// applied through versioned migration scripts that can be rolled back
// cleanly.
describe('runMigrations (TC-MAINT-002)', () => {
  beforeEach(async () => {
    await write({
      '001_widgets.up.sql': 'CREATE TABLE widgets (id INTEGER PRIMARY KEY); CREATE INDEX widgets_idx ON widgets (id);',
      '001_widgets.down.sql': 'DROP TABLE widgets;',
      '002_gadgets.up.sql': 'CREATE TABLE gadgets (id INTEGER PRIMARY KEY REFERENCES widgets (id));',
      '002_gadgets.down.sql': 'DROP TABLE gadgets;',
      'README.txt': 'not a migration',
    });
  });

  it('creates the schema, applies every migration in version order, and records each one', async () => {
    const result = await runMigrations(db, { schema: 'mig_up', dir });

    expect(result.ran).toEqual(['001_widgets', '002_gadgets']);
    expect(await tables('mig_up')).toEqual(['gadgets', 'schema_migrations', 'widgets']);
    expect(await versions('mig_up')).toEqual([1, 2]);
    // Unqualified names in a script land in the service's schema, never public.
    expect(await tables('public')).toEqual([]);
  });

  it('is idempotent: a re-run applies nothing, and a new migration is applied on its own', async () => {
    await runMigrations(db, { schema: 'mig_rerun', dir });

    expect((await runMigrations(db, { schema: 'mig_rerun', dir })).ran).toEqual([]);

    await write({
      '003_doohickeys.up.sql': 'CREATE TABLE doohickeys (id INTEGER);',
      '003_doohickeys.down.sql': 'DROP TABLE doohickeys;',
    });
    expect((await runMigrations(db, { schema: 'mig_rerun', dir })).ran).toEqual(['003_doohickeys']);
    expect(await versions('mig_rerun')).toEqual([1, 2, 3]);
  });

  it('rolls back the latest migration, or the latest N, newest first, and can re-apply them', async () => {
    await runMigrations(db, { schema: 'mig_down', dir });

    expect((await runMigrations(db, { schema: 'mig_down', dir, direction: 'down' })).ran).toEqual(['002_gadgets']);
    expect(await tables('mig_down')).toEqual(['schema_migrations', 'widgets']);
    expect(await versions('mig_down')).toEqual([1]);

    await runMigrations(db, { schema: 'mig_down', dir });
    expect((await runMigrations(db, { schema: 'mig_down', dir, direction: 'down', steps: 5 })).ran).toEqual([
      '002_gadgets',
      '001_widgets',
    ]);
    expect(await tables('mig_down')).toEqual(['schema_migrations']);
    expect(await versions('mig_down')).toEqual([]);

    expect((await runMigrations(db, { schema: 'mig_down', dir })).ran).toEqual(['001_widgets', '002_gadgets']);
  });

  it('runs each migration in a transaction: a failing script changes nothing and is not recorded', async () => {
    await write({
      '003_broken.up.sql': 'CREATE TABLE half_done (id INTEGER); SELECT * FROM no_such_table;',
      '003_broken.down.sql': 'DROP TABLE half_done;',
    });

    await expect(runMigrations(db, { schema: 'mig_fail', dir })).rejects.toThrow(/no_such_table/);

    // 001 and 002 committed before 003 failed; 003 left nothing behind.
    expect(await tables('mig_fail')).toEqual(['gadgets', 'schema_migrations', 'widgets']);
    expect(await versions('mig_fail')).toEqual([1, 2]);
  });

  it('refuses a migration without its down script, and an invalid schema name', async () => {
    await write({ '003_one_way.up.sql': 'SELECT 1;' });

    await expect(loadMigrations(dir)).rejects.toThrow('003_one_way needs both');
    await expect(runMigrations(db, { schema: 'Bad-Name', dir })).rejects.toThrow('invalid schema name');
  });
});

describe('migrateOnStartup', () => {
  it('retries while the database is unreachable, then migrates', async () => {
    await write({ '001_t.up.sql': 'CREATE TABLE t (id INTEGER);', '001_t.down.sql': 'DROP TABLE t;' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let calls = 0;
    const flaky = {
      query: (text: string, values?: unknown[]) => {
        if (++calls === 1) return Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
        return db.query(text, values);
      },
      exec: (sql: string) => db.exec(sql),
    };

    const result = await migrateOnStartup(flaky, { schema: 'mig_retry', dir }, { attempts: 3, delayMs: 1 });

    expect(result.ran).toEqual(['001_t']);
  });

  it('does not retry a failing script', async () => {
    await write({ '001_bad.up.sql': 'SELECT * FROM nope;', '001_bad.down.sql': 'SELECT 1;' });

    await expect(migrateOnStartup(db, { schema: 'mig_noretry', dir }, { attempts: 3, delayMs: 1 })).rejects.toThrow(/nope/);
  });
});

// STP TC-MAINT-002 (SRS §3.6.4): Verify each service's schema changes are
// applied through versioned migration scripts that can be rolled back
// cleanly.
// STP TC-DB-005 (SRS §3.4): Verify each service's tables are created in its
// own schema by its own versioned migrations ... (partial: each service's
// migrations create its tables in its own schema and nowhere else; the
// cross-schema writes are not checked here)
describe("the services' migrations (TC-MAINT-002, TC-DB-005)", () => {
  const services = [
    { service: 'auth', schema: 'auth', tables: ['addresses', 'auth_failure_counters', 'email_verification_tokens', 'password_reset_tokens', 'refresh_tokens', 'users'] },
    { service: 'product-search', schema: 'search', tables: ['categories', 'product_images', 'products'] },
    { service: 'cart', schema: 'cart', tables: ['cart_items', 'carts'] },
    {
      service: 'checkout',
      schema: 'checkout',
      tables: ['checkout_sessions', 'idempotency_keys', 'order_items', 'order_shipping_addresses', 'order_status_history', 'orders', 'payments'],
    },
  ];
  const dirOf = (service: string) => fileURLToPath(new URL(`../../../services/${service}/migrations`, import.meta.url));

  it.each(services)('$service: applies into the $schema schema, re-runs as a no-op, and rolls back completely', async ({ service, schema, tables: expected }) => {
    const migrations = await loadMigrations(dirOf(service));
    expect(migrations.length).toBeGreaterThan(0);

    await runMigrations(db, { schema, dir: dirOf(service) });
    expect(await tables(schema)).toEqual([...expected, 'schema_migrations'].sort());
    expect((await runMigrations(db, { schema, dir: dirOf(service) })).ran).toEqual([]);

    await runMigrations(db, { schema, dir: dirOf(service), direction: 'down', steps: migrations.length });
    expect(await tables(schema)).toEqual(['schema_migrations']);
    expect(await versions(schema)).toEqual([]);

    // And back up again, leaving the schema as a deployment has it.
    await runMigrations(db, { schema, dir: dirOf(service) });
    expect(await versions(schema)).toEqual(migrations.map((m) => m.version));
  });

  it('creates nothing in the public schema', async () => {
    expect(await tables('public')).toEqual([]);
  });
});
