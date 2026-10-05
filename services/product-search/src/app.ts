import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

/**
 * Builds the Express app. The database is injected so tests can supply a stub.
 */
export function createApp(db: Db): Express {
  const app = express();

  app.use(createHealthRouter(db));

  // product-search routes go here.

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
