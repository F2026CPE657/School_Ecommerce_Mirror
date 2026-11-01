// Internal product lookup (Product Search ICD §4.3, PCAT-INT-01), used by the
// Cart Service and, in future, any other internal caller. Supports SRS v1.2
// FR-3.1, FR-3.3, FR-3.4, which the Cart Service implements; docs/srs.md.
// Key-only: the X-Internal-Key header, no customer credential (§4.4).

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, requireInternalKey } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

/** A product as the Cart Service sees it (Product Search ICD PCAT-INT-01 response). */
export interface InternalProduct {
  id: string;
  sku: string;
  name: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  inventoryCount: number;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The service-to-service routes (Product Search ICD §4.3). Not routed by the
 * API Gateway. Any caller presenting X-Internal-Key = `internalApiKey`
 * (INTERNAL_API_KEY) is accepted; a missing or wrong key is 401 UNAUTHORIZED.
 */
export function createInternalRouter(db: Db, internalApiKey: string | undefined): Router {
  const router = Router();

  router.use('/internal', requireInternalKey(internalApiKey));

  // Validate a product and get its current price and stock, when the Cart
  // Service adds or adjusts a cart item (PCAT-INT-01).
  // FR-3.1, FR-3.3, FR-3.4: product existence, inventory, and current price
  // for the cart.
  router.get('/internal/products/:productId', async (req: Request<{ productId: string }>, res: Response) => {
    const { productId } = req.params;
    if (!UUID.test(productId)) throw productNotFound();

    const { rows } = await db.query(
      `SELECT id, sku, name, price::text AS price, inventory_count AS "inventoryCount",
         CASE WHEN inventory_count > 0 THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END AS availability
       FROM products
       WHERE id = $1`,
      [productId],
    );
    const product = rows[0] as InternalProduct | undefined;
    if (!product) throw productNotFound();
    res.json(product);
  });

  return router;
}

function productNotFound(): ApiError {
  return new ApiError('RESOURCE_NOT_FOUND', 'Product not found');
}
