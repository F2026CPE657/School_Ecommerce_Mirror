// Checkout/Order Service Express app: mounts the checkout and order routers.
// No SRS functional requirement itself (SRS v1.2, docs/srs.md); see
// checkout.ts and orders.ts for the FRs those routers implement.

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
 * Integration Adapter, address validation, Auth Service, Notification
 * Component) are injected so tests can supply stubs.
 *
 * Checkout ICD v1.2 §5.1: TLS 1.2+ is terminated by the API Gateway, and 429
 * RATE_LIMITED is a Gateway control (Table 7-1), so neither is implemented
 * here. The Gateway does not route /checkout/* or /orders/* yet (§5.1); in
 * development the service is reached on its own port.
 * ICD v1.2 gap: CHK-INT-01 (POST /internal/orders/{orderId}/status, §5.9),
 * the internal order-status and cancellation route, is not implemented, so
 * FR-4.14 status updates and FR-4.17 cancellation have no code yet.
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
