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
 * ICD v1.2 §5.1: TLS 1.2+ is terminated by the API Gateway, and 429
 * RATE_LIMITED is a Gateway control (Table 7-1), so neither is implemented
 * here. Clients reach /checkout/* and /orders/* through the Gateway (§5.1);
 * in development the service can also be called on its own port.
 * ICD v1.2 gap: CHK-INT-01 (POST /internal/orders/{orderId}/status, §5.9),
 * the internal order-status and cancellation route, is not implemented.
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
