// Internal product lookup for the Cart Service (Product Search ICD §4.3,
// PCAT-INT-01). Supports SRS v1.2 FR-3.1, FR-3.3, FR-3.4, which the Cart
// Service implements; docs/srs.md. Uses a service JWT where ICD v1.2 specifies
// the X-Internal-Key header (§4.4).

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, requireServiceToken } from '@ecommerce/shared';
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

/** The `sub` of the only service allowed to call /internal/* (Product Search ICD §4.3). */
export const INTERNAL_CALLERS: readonly string[] = ['cart'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The service-to-service routes (Product Search ICD §4.3). Not routed by the API Gateway, and
 * only the Cart Service's token (signed with `serviceJwtSecret`) is accepted.
 */
export function createInternalRouter(db: Db, serviceJwtSecret: string | undefined): Router {
  const router = Router();

  router.use('/internal', requireServiceToken(serviceJwtSecret, INTERNAL_CALLERS));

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
  return new ApiError(404, 'RESOURCE_NOT_FOUND', 'Product not found');
}
