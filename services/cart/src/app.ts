// Cart Service Express app: mounts the health check, the customer /cart routes
// (carts.ts) and the internal routes (internal.ts), which cite the FRs they
// implement (SRS v1.2, docs/srs.md). No SRS functional requirement here.

import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';
import { createCartRouter } from './carts.ts';
import type { ProductCatalog } from './catalog.ts';
import { DEFAULT_GUEST_CART_TTL_SECONDS } from './config.ts';
import { createInternalRouter } from './internal.ts';

export interface CartOptions extends AuthConfig {
  /** The Product Search Service's PCAT-INT-01 (see httpProductCatalog). */
  catalog: ProductCatalog;
  /**
   * GUEST_CART_TTL_SECONDS: a guest cart unused this long is EXPIRED (FR-3.6;
   * Cart ICD §4). Default 86,400.
   */
  guestCartTtlSeconds?: number;
}

/**
 * Builds the Express app. The database and Product Search Service are
 * injected so tests can supply stubs.
 */
export function createApp(
  db: TransactionalDb,
  { catalog, guestCartTtlSeconds = DEFAULT_GUEST_CART_TTL_SECONDS, ...auth }: CartOptions,
): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(express.json());
  app.use(createCartRouter(db, catalog, auth, { guestCartTtlSeconds }));
  app.use(createInternalRouter(db, catalog, auth, { guestCartTtlSeconds }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
