// Internal route the Checkout/Order Service calls before payment
// authorization (Cart ICD v1.2 §5.4, CART-INT-01). Implements SRS v1.2 FR-3.9
// (re-check every line against current inventory before checkout) and
// FR-3.12 (the guest-cart merge applies here too), and supports FR-3.10
// (supplies the cart and its snapshots for conversion to an order);
// docs/srs.md. CART-INT-02 (clearing the cart) is a direct write inside
// Checkout's order-placement transaction and has no route here.

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, requireInternalKey } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';
import { getItems, subtotal } from './carts.ts';
import type { CartItem, CartStatus } from './carts.ts';
import type { ProductCatalog } from './catalog.ts';
import { readCredentials } from './identity.ts';
import type { MergeResult } from './identity.ts';
import { resolveCartWithMerge } from './merge.ts';

/**
 * CART-INT-01's response body: the Cart representation (Cart ICD Table 6-1)
 * without itemCount, with the same line items as CART-EXT-01 (Table 6-2).
 */
export interface InternalCartResponse {
  cartId: string;
  status: CartStatus;
  items: CartItem[];
  subtotal: string;
  /** Only on the response to the request that merged a guest cart (ICD §4.1). */
  merge?: MergeResult;
}

export interface InternalRouteOptions {
  /** GUEST_CART_TTL_SECONDS (FR-3.6). */
  guestCartTtlSeconds: number;
}

/**
 * The service-to-service routes (Cart ICD §5.4). Not routed by the API
 * Gateway; a missing or wrong X-Internal-Key is 401 UNAUTHORIZED before
 * anything else is looked at (ICD §9.4).
 */
export function createInternalRouter(
  db: TransactionalDb,
  catalog: ProductCatalog,
  auth: AuthConfig,
  { guestCartTtlSeconds }: InternalRouteOptions,
): Router {
  const router = Router();

  router.use('/internal', requireInternalKey(auth.internalApiKey));

  // Resolve and read the acting cart for checkout (CART-INT-01). The
  // customer's forwarded credential (bearer and/or X-Cart-Session-Token)
  // resolves the cart exactly as on /cart (ICD §4), except that no cart is
  // ever created: nothing resolved is 404 CART_NOT_FOUND.
  // FR-3.12: with both credentials forwarded, the guest cart is merged first
  // (ICD §4.1; the merge creates the user's cart if needed), so a guest who
  // logs in during checkout continues with the merged cart.
  // FR-3.9: every line is re-checked against current inventory (PCAT-INT-01);
  // short lines, and lines whose product left the catalog, are 409
  // INSUFFICIENT_INVENTORY listing their productIds.
  // FR-3.10: supplies the cart's lines and snapshots for conversion to an
  // order.
  router.get('/internal/carts/current', async (req: Request, res: Response) => {
    const creds = readCredentials(req, auth);
    const cart = await resolveCartWithMerge(db, catalog, creds, { create: false, guestCartTtlSeconds });
    if (!cart) throw new ApiError('CART_NOT_FOUND', 'No active cart for this customer');

    const items = await getItems(db, cart.cartId);
    await recheckInventory(catalog, items);

    const body: InternalCartResponse = {
      cartId: cart.cartId,
      status: 'ACTIVE',
      items,
      subtotal: subtotal(items),
      ...(cart.merge ? { merge: cart.merge } : {}),
    };
    res.json(body);
  });

  return router;
}

/**
 * FR-3.9: throws 409 INSUFFICIENT_INVENTORY, with details.productIds, if any
 * line's quantity exceeds the product's current inventoryCount; a product
 * PCAT-INT-01 no longer finds counts as zero inventory. An unreachable
 * catalog propagates as 502 DEPENDENCY_UNAVAILABLE (ICD §5.3).
 */
async function recheckInventory(catalog: ProductCatalog, items: CartItem[]): Promise<void> {
  const products = await Promise.all(items.map((item) => catalog.getProduct(item.productId)));
  const productIds = items
    .filter((item, i) => item.quantity > (products[i]?.inventoryCount ?? 0))
    .map((item) => item.productId);
  if (productIds.length > 0) {
    throw new ApiError('INSUFFICIENT_INVENTORY', 'One or more items exceed available inventory', { productIds });
  }
}
