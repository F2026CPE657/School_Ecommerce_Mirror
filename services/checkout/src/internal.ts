// The internal order-status route (CHK-INT-01). Implements SRS v1.2
// (docs/srs.md) FR-4.14 (order status lifecycle), FR-4.16
// (ORDER_STATUS_CHANGED email), and FR-4.17 (cancellation before shipment,
// voiding the payment and restoring inventory).
// "ICD", bare § references, and table numbers in this file mean the
// Checkout/Order Service ICD v1.2 (docs/icd/checkout-order-service.md);
// TC numbers are STP v1.1 (docs/stp.md).

import express, { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, requireInternalKey, withTransaction } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';

import { restoreInventory } from './carts.ts';
import { invalidStatusTransition, orderNotFound } from './errors.ts';
import { createGatewayTimer } from './gateway-timing.ts';
import type { Notifier } from './integrations/notifier.ts';
import { PaymentGatewayTimeoutError, PaymentGatewayUnavailableError } from './integrations/payment-gateway.ts';
import type { PaymentGateway } from './integrations/payment-gateway.ts';
import { isPermittedTransition, loadOrderForTransition, loadOrderLines, recordStatusChange } from './order-store.ts';
import type { OrderStatus } from './order-store.ts';
import { parseInternalOrderId, parseStatusTransitionRequest } from './validation.ts';

export interface InternalRouteDependencies {
  /** INTERNAL_API_KEY: the only credential CHK-INT-01 accepts (§9.5). */
  internalApiKey: string;
  /** The Payment Integration Adapter (§5.6), normally wrapped in withResilience. */
  paymentGateway: PaymentGateway;
  notifier: Notifier;
  /** Where gateway timings are logged (§8). Defaults to console.info. */
  log?: (line: string) => void;
}

/**
 * CHK-INT-01 (§5.9). Never routed by the API Gateway (§9.5, TC-INT-008).
 * Mounted before the app-wide JSON parser, so the X-Internal-Key check comes
 * before anything else, including body parsing.
 */
export function createInternalRouter(db: TransactionalDb, deps: InternalRouteDependencies): Router {
  const { paymentGateway, notifier } = deps;
  const timedGatewayCall = createGatewayTimer(deps.log ?? ((line: string) => console.info(line)));
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-INT-01  POST /internal/orders/{orderId}/status — Apply Order Status
  //   Transition (Internal)
  // Traces to: FR-4.14, FR-4.16, FR-4.17 (ICD v1.2 §5.9); TC-CHK-021,
  //   TC-CHK-022, TC-CHK-024, TC-CHK-025, TC-INT-008
  //
  // Validates the requested transition against Table 6-6 and applies it
  // (Order.updateStatus(), SDD §4.4). Authenticated by X-Internal-Key alone
  // (401 UNAUTHORIZED if missing or wrong); no customer credential is
  // forwarded or required. A transition to CANCELLED (FR-4.17) first voids
  // the authorization through the Payment Integration Adapter, outside any
  // database transaction; if the void fails nothing changes (502 / 504).
  // Then, in one short transaction: lock the orders row, update status and
  // updated_at, append order_status_history (from, to, reason), and on
  // cancellation set the payment VOIDED and restore inventory (§5.5). No
  // other transition has a payment effect. After commit,
  // ORDER_STATUS_CHANGED goes to orders.contact_email (FR-4.16, §5.8).
  // ---------------------------------------------------------------------------
  router.post(
    '/internal/orders/:orderId/status',
    requireInternalKey(deps.internalApiKey),
    express.json(),
    async (req: Request<{ orderId: string }>, res: Response) => {
      // 400 VALIDATION_ERROR: malformed orderId, or newStatus missing or not
      // PROCESSING, SHIPPED, DELIVERED, or CANCELLED (PLACED included).
      const orderId = parseInternalOrderId(req.params.orderId);
      const { newStatus, reason } = parseStatusTransitionRequest(req.body);

      // 404 ORDER_NOT_FOUND; 409 INVALID_STATUS_TRANSITION (Table 6-6).
      const order = await loadOrderForTransition(db, orderId);
      if (!order) throw orderNotFound();
      if (!isPermittedTransition(order.status, newStatus)) throw invalidStatusTransition(order.status, newStatus);

      // FR-4.17, §5.6.1: void before any transaction opens (TC-DB-007), keyed
      // by the orderId and the payment's gateway reference. Not accepted
      // (false) or unreachable is 502, a timeout 504; either way nothing
      // has changed.
      if (newStatus === 'CANCELLED' && order.gatewayReference !== null) {
        const gatewayReference = order.gatewayReference;
        let accepted: boolean;
        try {
          accepted = await timedGatewayCall(res, 'void', () =>
            paymentGateway.voidAuthorization({ orderId, gatewayReference }),
          );
        } catch (err) {
          if (err instanceof PaymentGatewayTimeoutError) {
            throw new ApiError('PAYMENT_GATEWAY_TIMEOUT', 'The payment service did not respond in time.');
          }
          if (err instanceof PaymentGatewayUnavailableError) throw voidUnavailable();
          throw err;
        }
        if (!accepted) throw voidUnavailable();
      }

      // One short transaction; no network call inside it.
      const result = await withTransaction(db, async (tx) => {
        // Lock the orders row and re-check the transition, in case a
        // concurrent call changed the status since it was read above.
        const locked = await loadOrderForTransition(tx, orderId, { forUpdate: true });
        if (!locked) throw orderNotFound();
        if (!isPermittedTransition(locked.status, newStatus)) throw invalidStatusTransition(locked.status, newStatus);

        const updatedAt = await recordStatusChange(tx, { orderId, from: locked.status, to: newStatus, reason });
        const lines = await loadOrderLines(tx, orderId);
        // §5.5, FR-4.17: a cancelled order's stock goes back, in ascending
        // productId order, in this same transaction (TC-CHK-022).
        if (newStatus === 'CANCELLED') await restoreInventory(tx, lines);
        return { previousStatus: locked.status, updatedAt, lines, order: locked };
      });

      // FR-4.16, §5.8: ORDER_STATUS_CHANGED to orders.contact_email after
      // commit, fire-and-forget, on every transition (TC-CHK-025).
      try {
        notifier.send({
          to: result.order.contactEmail,
          template: 'ORDER_STATUS_CHANGED',
          data: {
            orderId,
            status: newStatus,
            previousStatus: result.previousStatus,
            items: result.lines.map(({ name, quantity, lineTotal }) => ({ name, quantity, lineTotal })),
            total: result.order.total,
            currency: result.order.currency,
          },
        });
      } catch (err) {
        console.error('could not queue order status email:', (err as Error).message);
      }

      res.json({
        orderId,
        status: newStatus as OrderStatus,
        previousStatus: result.previousStatus,
        updatedAt: result.updatedAt.toISOString(),
      });
    },
  );

  return router;
}

/** §5.9: the void could not be made or was not accepted (D33). */
function voidUnavailable(): ApiError {
  return new ApiError('PAYMENT_GATEWAY_UNAVAILABLE', 'The payment service is temporarily unavailable.');
}
