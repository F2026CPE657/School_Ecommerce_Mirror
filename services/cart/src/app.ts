// Cart Service Express app: mounts the health check, the customer /cart routes
// (carts.ts) and the internal routes (internal.ts), which cite the FRs they
// implement (SRS v1.2, docs/srs.md). No SRS functional requirement here.

import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';
import { createCartRouter } from './carts.ts';
import type { ProductCatalog } from './catalog.ts';
import { createInternalRouter } from './internal.ts';

export interface CartOptions extends AuthConfig {
  /** The Product Search Service's PCAT-INT-01 (see httpProductCatalog). */
  catalog: ProductCatalog;
}

/**
 * Builds the Express app. The database and Product Search Service are
 * injected so tests can supply stubs.
 */
export function createApp(db: Db, { catalog, ...auth }: CartOptions): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(express.json());
  app.use(createCartRouter(db, catalog, auth));
  app.use(createInternalRouter(db, auth));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
