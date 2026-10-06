import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPool } from '../src/db.ts';

// Supports STP TC-INT-008 (reconnect after a transient connectivity loss) for
// every service: when postgres drops an idle pooled connection, pg reports it
// as an 'error' event on the pool. With no listener, Node treats that as an
// uncaught exception and the service process crashes.

describe('createPool', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('survives an idle connection being dropped by the server, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Creating a pool doesn't connect, so no database is needed.
    const pool = createPool('postgres://user:pass@127.0.0.1:1/none');

    // What pg emits when the server terminates an idle connection.
    expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('idle connection lost'), expect.stringContaining('terminating'));

    await pool.end();
  });
});
