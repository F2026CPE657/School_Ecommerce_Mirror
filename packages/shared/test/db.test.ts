import { afterEach, describe, expect, it, vi } from 'vitest';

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
  afterEach(() => {
    vi.restoreAllMocks();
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
});
