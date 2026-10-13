import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, notFoundHandler } from '@ecommerce/shared';

import { createCheckoutRouter } from './checkout.ts';
import type { CheckoutDependencies } from './checkout.ts';
import type { TransactionalDb } from './db.ts';
import { checkoutErrorHandler } from './errors.ts';
import { createOrdersRouter } from './orders.ts';

export type CheckoutOptions = CheckoutDependencies;

/**
 * Builds the Express app. The database and every external dependency (Payment
 * Gateway, address validation, Auth Service, email) are injected so tests can
 * supply stubs.
 *
 * Rate limiting (429 RATE_LIMITED) and TLS are Routing Layer controls and are
 * not implemented here.
 */
export function createApp(db: TransactionalDb, options: CheckoutOptions): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(express.json());
  app.use(createCheckoutRouter(db, options));
  app.use(createOrdersRouter(db, options.tokens));

  app.use(notFoundHandler);
  app.use(checkoutErrorHandler);

  return app;
}
