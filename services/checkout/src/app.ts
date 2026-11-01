// Checkout/Order Service Express app: mounts the checkout, order, and
// internal order-status routers. No SRS functional requirement itself (SRS
// v1.2, docs/srs.md); see checkout.ts, orders.ts, and internal.ts for the FRs
// those routers implement.

import express from 'express';
import type { Express } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';

import { createCheckoutRouter } from './checkout.ts';
import type { CheckoutDependencies } from './checkout.ts';
import { createInternalRouter } from './internal.ts';
import { createOrdersRouter } from './orders.ts';

export type CheckoutOptions = CheckoutDependencies;

/**
 * Builds the Express app. The database and every external dependency (Payment
 * Integration Adapter, Auth Service AUTH-INT-01, Cart Service CART-INT-01,
 * Notification Component) are injected so tests can supply stubs.
 *
 * Checkout ICD v1.2 §5.1: TLS 1.2+ is terminated by the API Gateway, and 429
 * RATE_LIMITED is a Gateway control (Table 7-1), so neither is implemented
 * here. The Gateway routes /checkout/* and /orders/* to this service (§5.1);
 * in development it can also be reached on its own port. CHK-INT-01 (§5.9) is
 * mounted first, with its own X-Internal-Key check and JSON parser; the
 * Gateway never routes /internal/* (§9.5).
 */
export function createApp(db: TransactionalDb, options: CheckoutOptions): Express {
  const app = express();

  app.use(createHealthRouter(db));

  app.use(createInternalRouter(db, options));
  app.use(express.json());
  app.use(createCheckoutRouter(db, options));
  app.use(createOrdersRouter(db, options.tokens));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
