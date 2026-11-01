// Product Search Service Express app: mounts the health check, the public
// /products routes (products.ts) and /categories routes (categories.ts), and
// the internal routes (internal.ts), which cite the FRs they implement (SRS
// v1.2, docs/srs.md). No SRS functional requirement here.

import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { createCategoriesRouter } from './categories.ts';
import { createInternalRouter } from './internal.ts';
import { createProductsRouter } from './products.ts';

export interface ProductSearchOptions {
  /**
   * INTERNAL_API_KEY: the X-Internal-Key that callers of /internal/* must send
   * (Product Search ICD §4.3, §4.4). Unset: every /internal/* request is
   * rejected.
   */
  internalApiKey?: string;
}

/**
 * Builds the Express app. The database is injected so tests can supply a stub.
 */
export function createApp(db: Db, { internalApiKey }: ProductSearchOptions = {}): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(createProductsRouter(db));
  app.use(createCategoriesRouter(db));
  app.use(createInternalRouter(db, internalApiKey));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
