import { ApiError, ServiceCallError, createServiceClient } from '@ecommerce/shared';

/** What the Cart Service needs to know about a product (ICD PCAT-INT-01). */
export interface CatalogProduct {
  id: string;
  name: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  inventoryCount: number;
}

/**
 * The Product Search Service's internal product lookup (ICD §5.3,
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
 * PCAT-INT-01 over HTTP (Product Search Service OpenAPI, internalGetProduct):
 * `GET {baseUrl}/internal/products/{productId}`, answering 200 with the
 * product or 404 if there's no such product. Goes through the shared service
 * client, so the call carries a service token signed with `serviceJwtSecret`,
 * is retried if Product Search can't be reached, and fails fast while its
 * circuit breaker is open. Without a secret, Product Search answers 401, which
 * surfaces as DEPENDENCY_UNAVAILABLE.
 */
export function httpProductCatalog(
  baseUrl: string,
  serviceJwtSecret: string | undefined,
  fetchFn: typeof fetch = fetch,
): ProductCatalog {
  const client = createServiceClient({
    service: 'product-search',
    baseUrl,
    caller: { name: SERVICE_NAME, secret: serviceJwtSecret },
    timeoutMs: CATALOG_TIMEOUT_MS,
    fetch: fetchFn,
  });

  return {
    async getProduct(productId) {
      let res: Response;
      try {
        res = await client.request(`/internal/products/${encodeURIComponent(productId)}`);
      } catch (err) {
        if (!(err instanceof ServiceCallError)) throw err;
        console.error('product catalog:', err.message);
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
