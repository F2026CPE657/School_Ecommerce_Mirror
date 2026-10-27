// Order history and status routes. Implements SRS v1.2 (docs/srs.md)
// FR-1.20, FR-1.21 (list and view past orders), FR-4.14 (partial: status is
// reported, never updated), FR-4.15 (view order status), and §3.6.3 owner-only
// access.
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md); TC numbers are STP
// v1.1. Each "Traces to" line mirrors that endpoint's ICD Traces To row.

import { Router } from 'express';
import type { Request, Response } from 'express';

import type { Db } from '@ecommerce/shared';

import { forbidden, validationError } from './errors.ts';
import { identify } from './identity.ts';
import type { TokenConfig } from './identity.ts';
import { ORDER_STATUSES, listOrders, loadOrderDetail, loadOrderStatus } from './order-store.ts';
import type { OrderStatus } from './order-store.ts';
import { parseIntQuery, parseOrderId } from './validation.ts';

/**
 * Order history and tracking, CHK-EXT-06 to CHK-EXT-08 (ICD v1.2 §5.1).
 *
 * §4.1: these need a bearer access token, because FR-1.20, FR-1.21, and
 * FR-4.15 grant them to registered users only; a guest cart token gets 401
 * (TC-SEC-007). A guest sees their order only in the CHK-EXT-05 response and
 * by email.
 * §9.3: ownership is enforced by comparing orders.user_id with the token's
 * sub claim before any data is returned (TC-SEC-006).
 */
export function createOrdersRouter(db: Db, tokens: TokenConfig): Router {
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-EXT-06  GET /orders — List Order History
  // Traces to: FR-1.20 (ICD v1.2 §5.1); TC-ACC-032, TC-SEC-007
  //
  // Returns a paginated list of every order placed by the authenticated user
  // (FR-1.20), newest first, optionally filtered by status. Only orders whose
  // user_id equals the token's sub claim are returned; guest orders, which
  // have a null user_id, never appear.
  // ---------------------------------------------------------------------------
  router.get('/orders', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: false });
    if (identity.kind !== 'user') throw forbidden();

    const page = parseIntQuery(req.query.page, 'page', 1, 1, Number.MAX_SAFE_INTEGER);
    const pageSize = parseIntQuery(req.query.pageSize, 'pageSize', 20, 1, 50);
    const status = parseStatus(req.query.status);

    const { orders, totalItems } = await listOrders(db, identity.userId, { page, pageSize, status });
    res.json({ orders, page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-07  GET /orders/{orderId} — Retrieve Order Detail
  // Traces to: FR-1.21 (ICD v1.2 §5.1); TC-ACC-033, TC-SEC-006
  //
  // Returns the full detail of one past order (FR-1.21): its items with
  // immutable unit prices (SRS §3.4, TC-DB-004), totals, shipping address
  // snapshot, masked payment description, current status, and status
  // history. §9.3: an order that doesn't exist and an order owned by another
  // user both return the same 403 FORBIDDEN, so the endpoint can't be used to
  // discover other customers' orders.
  // ---------------------------------------------------------------------------
  router.get('/orders/:orderId', async (req: Request<{ orderId: string }>, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: false });
    if (identity.kind !== 'user') throw forbidden();
    const orderId = parseOrderId(req.params.orderId);

    const order = await loadOrderDetail(db, orderId, identity.userId);
    if (!order) throw forbidden();
    res.json(order);
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-08  GET /orders/{orderId}/status — Retrieve Order Status
  // Traces to: FR-4.14, FR-4.15 (ICD v1.2 §5.1); TC-CHK-021, TC-CHK-023,
  //   TC-SEC-006
  //
  // FR-4.14 (partial: no code updates the status; CHK-INT-01, which
  // TC-CHK-021 exercises, is missing). This route itself is TC-CHK-023.
  //
  // Returns only the order's current lifecycle status (FR-4.14, Table 6-6)
  // for display on the registered user's account dashboard (FR-4.15). A
  // lightweight alternative to CHK-EXT-07, meant for polling. Same ownership
  // rule as CHK-EXT-07 (§9.3).
  // ---------------------------------------------------------------------------
  router.get('/orders/:orderId/status', async (req: Request<{ orderId: string }>, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: false });
    if (identity.kind !== 'user') throw forbidden();
    const orderId = parseOrderId(req.params.orderId);

    const status = await loadOrderStatus(db, orderId, identity.userId);
    if (!status) throw forbidden();
    res.json(status);
  });

  return router;
}

/** CHK-EXT-06 `status` query parameter: one of the Table 6-6 values, else 400. */
function parseStatus(value: unknown): OrderStatus | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(ORDER_STATUSES as readonly string[]).includes(value)) {
    throw validationError(`status must be one of: ${ORDER_STATUSES.join(', ')}.`, 'status');
  }
  return value as OrderStatus;
}
