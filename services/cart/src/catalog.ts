// Client for the Product Search Service's product lookup (PCAT-INT-01), used
// to validate, price, and stock-check products as they are added or adjusted.
// Supports SRS v1.2 FR-3.1, FR-3.3, FR-3.4 (docs/srs.md).

import { ApiError, signServiceToken } from '@ecommerce/shared';

/** What the Cart Service needs to know about a product (ICD PCAT-INT-01). */
export interface CatalogProduct {
  id: string;
  name: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  inventoryCount: number;
}

/**
 * The Product Search Service's internal product lookup (Cart ICD §5.3,
 * PCAT-INT-01). Injected into createApp so tests can stub it.
 */
export interface ProductCatalog {
  /**
   * The product, or null if it doesn't exist. Throws a 502
   * DEPENDENCY_UNAVAILABLE ApiError if the Product Search Service can't be
   * reached or answers unexpectedly.
   */
  getProduct(productId: string): Promise<CatalogProduct | null>;
}

/** How long to wait for the Product Search Service. */
export const CATALOG_TIMEOUT_MS = 2_000;

/** This service's `sub` in the service tokens it sends. */
export const SERVICE_NAME = 'cart';

/**
 * PCAT-INT-01 over HTTP (Product Search ICD §4.3; v1.2 specifies X-Internal-Key):
 * `GET {baseUrl}/internal/products/{productId}` with a service token signed
 * with `serviceJwtSecret`, answering 200 with the product or 404 if there's no
 * such product. Without a secret, Product Search answers 401, which surfaces
 * as DEPENDENCY_UNAVAILABLE.
 */
export function httpProductCatalog(
  baseUrl: string,
  serviceJwtSecret: string | undefined,
  fetchFn: typeof fetch = fetch,
): ProductCatalog {
  return {
    async getProduct(productId) {
      const headers: Record<string, string> = {};
      if (serviceJwtSecret) headers.Authorization = `Bearer ${signServiceToken(serviceJwtSecret, SERVICE_NAME)}`;

      let res: Response;
      try {
        res = await fetchFn(`${baseUrl}/internal/products/${encodeURIComponent(productId)}`, {
          headers,
          signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
        });
      } catch (err) {
        console.error('product catalog unreachable:', err);
        throw unavailable();
      }

      if (res.status === 404) {
        // Read the body so the connection is released back to the pool.
        await res.text();
        return null;
      }
      if (!res.ok) {
        console.error(`product catalog answered HTTP ${res.status}`);
        await res.text();
        throw unavailable();
      }

      const body = (await res.json().catch(() => null)) as Partial<CatalogProduct> | null;
      if (
        typeof body?.id !== 'string' ||
        typeof body.name !== 'string' ||
        typeof body.price !== 'string' ||
        typeof body.inventoryCount !== 'number'
      ) {
        console.error('product catalog answered with an unexpected body:', body);
        throw unavailable();
      }
      return { id: body.id, name: body.name, price: body.price, inventoryCount: body.inventoryCount };
    },
  };
}

function unavailable(): ApiError {
  return new ApiError(502, 'DEPENDENCY_UNAVAILABLE', 'The Product Search Service is unavailable');
}
