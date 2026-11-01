import { Router } from 'express';
import type { Request, Response } from 'express';

import type { Db } from './db.ts';

// Liveness/readiness endpoints shared by every service. No SRS functional
// requirement (supports availability, SRS §3.6.2, docs/srs.md).

/**
 * The health endpoints every service exposes. Mount at the app root.
 *
 * These map onto Kubernetes probes: /health is the liveness probe (restart the
 * container if it fails), /ready is the readiness probe (stop sending traffic
 * while it fails).
 */
export function createHealthRouter(db: Db): Router {
  const router = Router();

  // Liveness: the process is running and can serve requests.
  router.get('/health', (_req: Request, res: Response) => {
    res.type('text/plain').send('ok');
  });

  // Readiness: can we still reach the database?
  router.get('/ready', async (_req: Request, res: Response) => {
    try {
      await db.query('SELECT 1');
      res.type('text/plain').send('up');
    } catch (err) {
      console.error('readiness check failed:', err);
      res.status(503).type('text/plain').send('down');
    }
  });

  return router;
}
