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
 * Order history and tracking (ICD §5.1, CHK-EXT-06..08). Every route needs a
 * registered user's access token; a guest cart token is not enough. A user
 * can only ever see their own orders: the token's `sub` must match the order's
 * user_id (IDOR control, TC-SEC-006/007).
 */
export function createOrdersRouter(db: Db, tokens: TokenConfig): Router {
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-EXT-06: List order history.
  // Implements FR-1.15 (registered users can see their past orders) and
  // FR-1.16 (with enough detail to tell them apart): newest first, paginated,
  // optionally filtered by status. Guest orders never appear.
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
  // CHK-EXT-07: Retrieve order detail.
  // Implements FR-1.16: a past order's items at the prices actually paid, its
  // shipping address snapshot, masked payment, and status history. ICD §9.3:
  // answers the same 403 whether the order doesn't exist or belongs to someone
  // else, so order IDs can't be probed.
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
  // CHK-EXT-08: Retrieve order status.
  // Implements FR-4.10 (orders move through PLACED, PROCESSING, SHIPPED,
  // DELIVERED, or CANCELLED) and FR-4.11 (customers can track an order's
  // current status). Same ownership rule as order detail.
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

function parseStatus(value: unknown): OrderStatus | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(ORDER_STATUSES as readonly string[]).includes(value)) {
    throw validationError(`status must be one of: ${ORDER_STATUSES.join(', ')}.`, 'status');
  }
  return value as OrderStatus;
}
