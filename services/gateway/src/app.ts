import express from 'express';
import type { Express, Request, Response } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db, User } from '@ecommerce/shared';

/**
 * Builds the Express app. The database is injected so tests can supply a stub.
 */
export function createApp(db: Db): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.get('/users', async (_req: Request, res: Response) => {
    const { rows } = await db.query(
      'SELECT id, email, username, created_at, updated_at FROM users ORDER BY id',
    );
    res.json(rows as User[]);
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
