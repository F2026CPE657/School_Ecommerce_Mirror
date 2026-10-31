/** Every service in the system, by the name it uses in service tokens and logs. */
export type ServiceName = 'gateway' | 'auth' | 'product-search' | 'cart' | 'checkout';

/** A service other services call over HTTP. */
export type DownstreamService = Exclude<ServiceName, 'gateway'>;

/**
 * Where each downstream service lives: the environment variable that sets its
 * base URL, and the default for the dev container, where each service runs on
 * its own port (see services/<name>/src/server.ts). The integration deployment
 * and Kubernetes set them to http://<name>:3000.
 */
export const SERVICE_ENDPOINTS: Readonly<Record<DownstreamService, { env: string; devUrl: string }>> = {
  auth: { env: 'AUTH_URL', devUrl: 'http://localhost:3001' },
  'product-search': { env: 'PRODUCT_SEARCH_URL', devUrl: 'http://localhost:3002' },
  cart: { env: 'CART_URL', devUrl: 'http://localhost:3003' },
  checkout: { env: 'CHECKOUT_URL', devUrl: 'http://localhost:3004' },
};

/** The base URL of `service` (no trailing slash), from its environment variable or the dev default. */
export function serviceUrl(service: DownstreamService, env: NodeJS.ProcessEnv = process.env): string {
  const { env: name, devUrl } = SERVICE_ENDPOINTS[service];
  return (env[name] || devUrl).replace(/\/+$/, '');
}

/**
 * Who may call each service's /internal/* routes: the whole service-to-service
 * trust graph, in one place. A call's service token must name one of these
 * callers (see requireServiceToken).
 */
export const INTERNAL_CALLERS: Readonly<Record<'auth' | 'product-search' | 'cart', readonly ServiceName[]>> = {
  // AUTH-INT-01: saved-address lookup during checkout.
  auth: ['checkout'],
  // PCAT-INT-01: product lookup when adding or changing a cart item.
  'product-search': ['cart'],
  // CART-INT-01..02: read and clear a cart for order conversion.
  cart: ['checkout'],
};
