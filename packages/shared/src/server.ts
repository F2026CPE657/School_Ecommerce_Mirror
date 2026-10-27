import type { Express } from 'express';
import type { Pool } from 'pg';

// Shared server startup and graceful shutdown. No SRS functional requirement
// (shared startup code, SRS §3.6.4, docs/srs.md).

/**
 * Starts `app` on `port`, and on SIGINT/SIGTERM (Ctrl+C, `docker stop`, a
 * Kubernetes pod shutting down) stops accepting requests and closes the pool
 * before exiting.
 */
export function startServer(name: string, app: Express, pool: Pool, port: number): void {
  const server = app.listen(port, () => {
    console.log(`${name} listening on http://localhost:${port}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => {
        void pool.end().then(() => process.exit(0));
      });
    });
  }
}
