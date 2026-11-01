import express from 'express';
import type { Express, Request, Response } from 'express';

import { errorHandler, notFoundHandler } from '@ecommerce/shared';

/**
 * Builds the Express app that serves the built pages (`npm run build` puts
 * them in dist/). Only for running the built site; in development, `npm run
 * dev` (Vite) serves the pages instead.
 */
export function createApp(distDir: string): Express {
  const app = express();

  // The same probes every service has (see packages/shared/src/health.ts).
  // There's no database here, so it's ready as soon as it's live.
  app.get('/health', (_req: Request, res: Response) => {
    res.type('text/plain').send('ok');
  });
  app.get('/ready', (_req: Request, res: Response) => {
    res.type('text/plain').send('up');
  });

  app.use(express.static(distDir));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
