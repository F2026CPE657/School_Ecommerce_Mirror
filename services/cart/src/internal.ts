// Internal routes the Checkout/Order Service uses to turn a cart into an order
// (CART-INT-01..02). Implements SRS v1.2 FR-3.10 (partial: supplies the cart
// for conversion) and FR-3.11 (clear the converted cart); docs/srs.md.
// Follows an older contract than Cart ICD v1.2 §5.4, where CART-INT-01 is
// GET /internal/carts/current (X-Internal-Key plus forwarded credential) and
// CART-INT-02 is a direct write with no HTTP route.

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, requireServiceToken } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { INTERNAL_CALLERS } from './auth.ts';
import type { AuthConfig } from './auth.ts';
import { getItems, subtotal } from './carts.ts';
import type { CartStatus } from './carts.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A line item as the Checkout/Order Service sees it (Cart ICD Table 6-2). */
export interface InternalCartItem {
  productId: string;
  quantity: number;
  unitPriceSnapshot: string;
}

/** GET /internal/carts/{cartId}'s response body (Cart ICD Table 6-1, CART-INT-01). */
export interface InternalCartResponse {
  cartId: string;
  status: CartStatus;
  items: InternalCartItem[];
  subtotal: string;
}

/**
 * The service-to-service routes (Cart ICD §5.4, CART-INT-01..02). Not routed by the
 * API Gateway, and only the Checkout/Order Service's token is accepted.
 */
export function createInternalRouter(db: Db, auth: AuthConfig): Router {
  const router = Router();

  router.use('/internal', requireServiceToken(auth.serviceJwtSecret, INTERNAL_CALLERS));

  // Read a cart for order conversion, the first step of the checkout saga
  // (CART-INT-01).
  // FR-3.10: supply the cart's items and price snapshots for conversion to an
  // order (partial: the conversion itself is Checkout's).
  router.get('/internal/carts/:cartId', async (req: Request<{ cartId: string }>, res: Response) => {
    const { cartId } = req.params;
    const status = await cartStatus(db, cartId);
    if (status === 'CONVERTED') throw alreadyConverted();

    const items = await getItems(db, cartId);
    const body: InternalCartResponse = {
      cartId,
      status,
      items: items.map(({ productId, quantity, unitPriceSnapshot }) => ({ productId, quantity, unitPriceSnapshot })),
      subtotal: subtotal(items),
    };
    res.json(body);
  });

  // Empty a cart and mark it CONVERTED, once payment is authorized
  // (CART-INT-02). One statement, so a cart is never left half-cleared; a
  // retry finds it already CONVERTED and gets a 409.
  // FR-3.11: clear the originating cart and its line items after conversion.
  // (SRS v1.2 §3.4 requires this in the order-placement transaction; Checkout
  // does that with a direct write, so it doesn't call this route.)
  router.post('/internal/carts/:cartId/clear', async (req: Request<{ cartId: string }>, res: Response) => {
    const { cartId } = req.params;
    if (!UUID.test(cartId)) throw cartNotFound();

    const { rows } = await db.query(
      `WITH cleared AS (
         UPDATE carts SET status = 'CONVERTED', updated_at = now()
         WHERE id = $1 AND status <> 'CONVERTED'
         RETURNING id, status
       ), emptied AS (
         DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM cleared)
       )
       SELECT id AS "cartId", status FROM cleared`,
      [cartId],
    );
    if (rows[0]) {
      res.json(rows[0]);
      return;
    }
    // Nothing cleared: tell "no such cart" from "already converted".
    await cartStatus(db, cartId);
    throw alreadyConverted();
  });

  return router;
}

/** The cart's status; throws 404 CART_NOT_FOUND if there's no such cart. */
async function cartStatus(db: Db, cartId: string): Promise<CartStatus> {
  if (!UUID.test(cartId)) throw cartNotFound();
  const { rows } = await db.query('SELECT status FROM carts WHERE id = $1', [cartId]);
  const cart = rows[0] as { status: CartStatus } | undefined;
  if (!cart) throw cartNotFound();
  return cart.status;
}

function cartNotFound(): ApiError {
  return new ApiError(404, 'CART_NOT_FOUND', 'No such cart');
}

function alreadyConverted(): ApiError {
  return new ApiError(409, 'CART_ALREADY_CONVERTED', 'This cart has already been converted to an order');
}
