import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { createInternalRouter } from './internal.ts';
import { createProductsRouter } from './products.ts';

export interface ProductSearchOptions {
  /**
   * HS256 secret for service-to-service tokens (ICD §4.3, §4.4). Unset: every
   * /internal/* request is rejected.
   */
  serviceJwtSecret?: string;
}

/**
 * Builds the Express app. The database is injected so tests can supply a stub.
 */
export function createApp(db: Db, { serviceJwtSecret }: ProductSearchOptions = {}): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(createProductsRouter(db));
  app.use(createInternalRouter(db, serviceJwtSecret));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
