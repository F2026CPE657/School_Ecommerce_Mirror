import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, INTERNAL_CALLERS as ALL_INTERNAL_CALLERS, requireServiceToken } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

/** A product as the Cart Service sees it (OpenAPI InternalProduct). */
export interface InternalProduct {
  id: string;
  sku: string;
  name: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  inventoryCount: number;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK';
}

/** The services allowed to call /internal/* (ICD §4.3), from the shared registry. */
export const INTERNAL_CALLERS = ALL_INTERNAL_CALLERS['product-search'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The service-to-service routes (ICD §4.3). Not routed by the API Gateway, and
 * only the Cart Service's token (signed with `serviceJwtSecret`) is accepted.
 */
export function createInternalRouter(db: Db, serviceJwtSecret: string | undefined): Router {
  const router = Router();

  router.use('/internal', requireServiceToken(serviceJwtSecret, INTERNAL_CALLERS));

  // Validate a product and get its current price and stock, when the Cart
  // Service adds or adjusts a cart item (PCAT-INT-01).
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
