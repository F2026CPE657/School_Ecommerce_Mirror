import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import type { Db, User } from './db.ts';

/**
 * Builds the Express app. The database is injected so tests can supply a stub.
 */
export function createApp(db: Db): Express {
  const app = express();

  // Liveness: the process is running and can serve requests.
  app.get('/health', (_req: Request, res: Response) => {
    res.type('text/plain').send('ok');
  });

  // Readiness: can we still reach the database?
  app.get('/db-health', async (_req: Request, res: Response) => {
    try {
      await db.query('SELECT 1');
      res.type('text/plain').send('up');
    } catch (err) {
      console.error('db-health check failed:', err);
      res.status(503).type('text/plain').send('down');
    }
  });

  app.get('/users', async (_req: Request, res: Response) => {
    const { rows } = await db.query(
      'SELECT id, email, username, created_at, updated_at FROM users ORDER BY id',
    );
    res.json(rows as User[]);
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not Found' });
  });

  // Express 5 forwards rejected async handlers here automatically.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  });

  return app;
}
