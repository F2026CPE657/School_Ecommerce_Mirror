import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPool } from '../src/db.ts';

// Shared database pool. Covers STP v1.1 §13.5 (TC-INT-006, partial); see
// docs/stp.md. When postgres drops an idle pooled connection, pg reports it as
// an 'error' event on the pool. With no listener, Node treats that as an
// uncaught exception and the service process crashes.

// STP TC-INT-006 (SRS §3.1.3, §3.4 PostgreSQL): Verify that after a transient
// connectivity loss requests return 503 SERVICE_UNAVAILABLE with no partial
// writes until reconnection. (partial: the pool survives and logs a dropped
// idle connection, so the service can reconnect instead of crashing)
describe('createPool', () => {
  beforeEach(() => {
    vi.stubEnv('PGHOST', 'postgres');
    vi.stubEnv('PGUSER', 'user');
    vi.stubEnv('PGPASSWORD', 'password');
    vi.stubEnv('PGDATABASE', 'db');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('survives an idle connection being dropped by the server, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Creating a pool doesn't connect, so no database is needed.
    const pool = createPool();

    // What pg emits when the server terminates an idle connection.
    expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('idle database connection failed'), expect.stringContaining('terminating'));

    await pool.end();
  });

  // STP TC-SEC-009 (SRS §3.5, §3.6.3): Verify ... database credentials are
  // supplied only through environment variables ... (partial: createPool has
  // no built-in credentials and refuses to start without them)
  it.each(['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'])('refuses to start when %s is not set', (name) => {
    vi.stubEnv(name, '');

    expect(() => createPool()).toThrow(name);
  });

  // SDD §2.3: each service connects with its own <SERVICE>_DB_URL, falling
  // back to the PG* variables, with search_path set to its schema.
  it("uses the service's connection string when set, with search_path = its schema", async () => {
    vi.stubEnv('CART_DB_URL', 'postgres://cart_user:secret@db.example:6543/shop');
    const pool = createPool({ schema: 'cart', urlEnv: 'CART_DB_URL' });

    expect(pool.options).toMatchObject({
      connectionString: 'postgres://cart_user:secret@db.example:6543/shop',
      options: '-c search_path=cart,public',
    });
    await pool.end();
  });

  it('falls back to the PG* variables when the connection-string variable is unset', async () => {
    vi.stubEnv('CART_DB_URL', '');
    const pool = createPool({ schema: 'cart', urlEnv: 'CART_DB_URL' });

    expect(pool.options).toMatchObject({ host: 'postgres', user: 'user', database: 'db', options: '-c search_path=cart,public' });
    expect(pool.options).not.toHaveProperty('connectionString');
    await pool.end();
  });

  it('needs no PG* variables when the connection string is set', async () => {
    vi.stubEnv('PGHOST', '');
    vi.stubEnv('PGPASSWORD', '');
    vi.stubEnv('SEARCH_DB_URL', 'postgres://u:p@h/d');
    const pool = createPool({ schema: 'search', urlEnv: 'SEARCH_DB_URL' });

    expect(pool.options).toMatchObject({ connectionString: 'postgres://u:p@h/d' });
    await pool.end();
  });

  it('refuses an invalid schema name', () => {
    expect(() => createPool({ schema: 'cart; DROP TABLE x' })).toThrow('invalid schema name');
  });
});
