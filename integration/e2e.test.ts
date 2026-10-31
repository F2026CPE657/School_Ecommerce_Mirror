import { randomUUID } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import { SERVICE_TOKEN_HEADER, signServiceToken } from '@ecommerce/shared';

// End-to-end tests: real customer journeys through the deployed gateway, so
// every hop is real -- gateway -> service, Cart -> Product Search
// (PCAT-INT-01), Checkout -> Auth (AUTH-INT-01), each with its service token.
// Needs the dev deployment: npm run integrate, then npm run test:integration.
//
// Each run registers fresh users, so it can run repeatedly against the same
// deployment; it does use up a little stock each time (npm run integrate
// resets the database).

const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://gateway:3000';

/**
 * The dev deployment's SERVICE_JWT_SECRET (.devcontainer/docker-compose.yml),
 * for the tests that call services directly to check /internal/* is locked
 * down. Those tests are skipped when the services can't be reached directly,
 * e.g. against Kubernetes, where only the gateway is published.
 */
const SERVICE_JWT_SECRET = process.env.SERVICE_JWT_SECRET ?? 'dev-service-jwt-secret';
const PRODUCT_SEARCH_URL = process.env.PRODUCT_SEARCH_URL ?? 'http://product-search:3000';
const AUTH_URL = process.env.AUTH_URL ?? 'http://auth:3000';

const PASSWORD = 'Integr8tion!Pw';
const ADDRESS = { line1: '301 Sparkman Dr', city: 'Huntsville', region: 'AL', postalCode: '35899', country: 'US' };

interface Call {
  method?: string;
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
}

async function call(path: string, { method = 'GET', body, token, headers = {} }: Call = {}, base = GATEWAY_URL) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, body: json, text };
}

/** Registers and logs in a fresh customer through the gateway; returns their access token. */
async function newCustomer(): Promise<{ email: string; token: string }> {
  const email = `e2e-${randomUUID().slice(0, 12)}@example.com`;
  const registered = await call('/auth/register', {
    method: 'POST',
    body: { email, password: PASSWORD, displayName: 'Integration Test' },
  });
  expect(registered.status, registered.text).toBe(201);

  const login = await call('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
  expect(login.status, login.text).toBe(200);
  return { email, token: login.body.accessToken as string };
}

/** An in-stock product from the catalog, through the gateway. */
async function inStockProduct(): Promise<{ id: string; name: string; price: string }> {
  const res = await call('/products?pageSize=50');
  expect(res.status, res.text).toBe(200);
  const product = (res.body.items as { id: string; name: string; price: string; availability: string }[]).find(
    (p) => p.availability === 'IN_STOCK',
  );
  if (!product) throw new Error('No in-stock product in the catalog; re-run npm run integrate to reset the database');
  return product;
}

/** Steps 1-3 of checkout; returns the summary. `who` is the caller's credential headers. */
async function checkoutToSummary(who: Call, addressStep: unknown, paymentToken = 'tok_visa') {
  const address = await call('/checkout/address', { ...who, method: 'POST', body: addressStep });
  expect(address.status, address.text).toBe(200);
  expect(address.body.nextStep).toBe('PAYMENT');

  const methods = await call('/checkout/payment-methods', who);
  expect(methods.status, methods.text).toBe(200);

  const payment = await call('/checkout/payment-method', {
    ...who,
    method: 'POST',
    body: { method: 'CARD', paymentToken },
  });
  expect(payment.status, payment.text).toBe(200);

  const summary = await call('/checkout/summary', who);
  expect(summary.status, summary.text).toBe(200);
  return summary.body as { summaryVersion: string; items: { productId: string }[]; total: string };
}

function confirm(who: Call, summaryVersion: string, idempotencyKey = randomUUID()) {
  return call('/checkout/confirm', {
    ...who,
    method: 'POST',
    body: { summaryVersion },
    headers: { ...who.headers, 'Idempotency-Key': idempotencyKey },
  });
}

beforeAll(async () => {
  const res = await call('/health/services').catch(() => undefined);
  if (!res) throw new Error(`Can't reach the gateway at ${GATEWAY_URL}. Start the dev deployment first: npm run integrate`);
  expect(res.body.status, JSON.stringify(res.body, null, 2)).toBe('ok');
});

describe('registered customer: browse, add to cart, check out with a saved address, view the order', () => {
  let token: string;
  let product: { id: string; name: string; price: string };
  let orderId: string;

  it('registers and logs in through the gateway (Auth Service)', async () => {
    ({ token } = await newCustomer());
    expect(token).toBeTruthy();
  });

  it('browses the catalog through the gateway (Product Search Service)', async () => {
    product = await inStockProduct();
  });

  it("adds the product to their cart; Cart checks it with Product Search using the Auth Service's token", async () => {
    const added = await call('/cart/items', { token, method: 'POST', body: { productId: product.id, quantity: 2 } });
    expect(added.status, added.text).toBe(201);
    expect(added.body).toMatchObject({ productId: product.id, name: product.name, quantity: 2 });

    const cart = await call('/cart', { token });
    expect(cart.status).toBe(200);
    expect(cart.body).toMatchObject({ itemCount: 2, items: [expect.objectContaining({ productId: product.id })] });
  });

  it('checks out with a saved address, which Checkout fetches from Auth on their behalf', async () => {
    const saved = await call('/auth/addresses', { token, method: 'POST', body: ADDRESS });
    expect(saved.status, saved.text).toBe(201);

    const summary = await checkoutToSummary({ token }, { savedAddressId: saved.body.id });
    expect(summary.items).toEqual([expect.objectContaining({ productId: product.id, quantity: 2 })]);

    const placed = await confirm({ token }, summary.summaryVersion);
    expect(placed.status, placed.text).toBe(201);
    expect(placed.headers.get('location')).toBe(`/orders/${placed.body.orderId}`);
    orderId = placed.body.orderId as string;
  });

  it('sees the order in their history and can track it', async () => {
    const orders = await call('/orders', { token });
    expect(orders.status).toBe(200);
    expect(orders.body.orders).toEqual([expect.objectContaining({ orderId, itemCount: 2 })]);

    const status = await call(`/orders/${orderId}/status`, { token });
    expect(status.status, status.text).toBe(200);
  });

  it('starts over with an empty cart, the old one converted into the order', async () => {
    const cart = await call('/cart', { token });

    expect(cart.status).toBe(200);
    expect(cart.body.itemCount).toBe(0);
  });

  it("cannot see another customer's order", async () => {
    const other = await newCustomer();

    const res = await call(`/orders/${orderId}`, { token: other.token });

    expect(res.status).toBe(403);
  });
});

describe('guest: add to cart and check out without an account', () => {
  it('places an order with the cart session token the Cart Service issued', async () => {
    const product = await inStockProduct();
    const added = await call('/cart/items', { method: 'POST', body: { productId: product.id, quantity: 1 } });
    expect(added.status, added.text).toBe(201);
    const sessionToken = added.headers.get('x-cart-session-token');
    expect(sessionToken).toBeTruthy();
    const guest: Call = { headers: { 'X-Cart-Session-Token': sessionToken as string } };

    const summary = await checkoutToSummary(guest, { address: ADDRESS, contactEmail: 'guest@example.com' });
    const placed = await confirm(guest, summary.summaryVersion);

    expect(placed.status, placed.text).toBe(201);
    expect(placed.body.orderId).toBeTruthy();
  });
});

describe('errors from services reach the client intact', () => {
  it('passes Product Search’s "no such product" through Cart as 404 PRODUCT_NOT_FOUND', async () => {
    const res = await call('/cart/items', { method: 'POST', body: { productId: randomUUID(), quantity: 1 } });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PRODUCT_NOT_FOUND');
  });

  it.each([
    // The Auth Service's OpenAPI names a bad token TOKEN_INVALID.
    ['/auth/profile', 'TOKEN_INVALID'],
    ['/cart', 'UNAUTHORIZED'],
    ['/orders', 'UNAUTHORIZED'],
  ])('rejects a forged access token at %s with 401 %s', async (path, code) => {
    const res = await call(path, { token: 'not-a-real-token' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe(code);
  });

  it('passes a payment decline through as 402 PAYMENT_DECLINED', async () => {
    const { token } = await newCustomer();
    const product = await inStockProduct();
    await call('/cart/items', { token, method: 'POST', body: { productId: product.id, quantity: 1 } });
    const summary = await checkoutToSummary({ token }, { address: ADDRESS }, 'tok_decline_insufficient_funds');

    const res = await confirm({ token }, summary.summaryVersion);

    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({ code: 'PAYMENT_DECLINED', details: { declineCategory: 'INSUFFICIENT_FUNDS' } });
  });

  it('replays an order confirmation with the same Idempotency-Key instead of placing it twice', async () => {
    const { token } = await newCustomer();
    const product = await inStockProduct();
    await call('/cart/items', { token, method: 'POST', body: { productId: product.id, quantity: 1 } });
    const summary = await checkoutToSummary({ token }, { address: ADDRESS });
    const key = randomUUID();

    const first = await confirm({ token }, summary.summaryVersion, key);
    const again = await confirm({ token }, summary.summaryVersion, key);

    expect(first.status, first.text).toBe(201);
    expect(again.status, again.text).toBe(201);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(again.body.orderId).toBe(first.body.orderId);
  });
});

describe('the gateway as the only way in', () => {
  it.each([
    '/internal/products/00000000-0000-4000-b000-000000000001',
    '/internal/carts/00000000-0000-4000-c000-000000000001',
    '/internal/addresses/00000000-0000-4000-a000-000000000001',
  ])('does not expose the service-to-service route %s', async (path) => {
    const res = await call(path, { headers: { [SERVICE_TOKEN_HEADER]: signServiceToken(SERVICE_JWT_SECRET, 'checkout') } });

    expect(res.status).toBe(404);
  });

  it('tags every response with an X-Request-Id, keeping one the client sent', async () => {
    const generated = await call('/products');
    const kept = await call('/products', { headers: { 'X-Request-Id': 'e2e-trace-1' } });

    expect(generated.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(kept.headers.get('x-request-id')).toBe('e2e-trace-1');
  });

  it("reports every service's circuit breaker closed while all is well", async () => {
    const res = await call('/health/services');

    for (const service of res.body.services as { service: string; circuit: string }[]) {
      expect(service.circuit, service.service).toBe('closed');
    }
  });
});

// Reaching services directly only works from inside the deployment's network
// (the dev container); skipped elsewhere.
const servicesReachable = await fetch(`${PRODUCT_SEARCH_URL}/health`, { signal: AbortSignal.timeout(2_000) }).then(
  (res) => res.ok,
  () => false,
);

describe.skipIf(!servicesReachable)('service-to-service authentication, called directly', () => {
  const product = `/internal/products/${randomUUID()}`;

  it.each([
    ['no service token', {}],
    ['a token for a service Product Search does not serve', { [SERVICE_TOKEN_HEADER]: signServiceToken(SERVICE_JWT_SECRET, 'checkout') }],
    ['a wrongly signed token', { [SERVICE_TOKEN_HEADER]: signServiceToken('not-the-secret', 'cart') }],
  ])('Product Search rejects a call with %s', async (_what, headers) => {
    const res = await call(product, { headers }, PRODUCT_SEARCH_URL);

    expect(res.status).toBe(401);
  });

  it("Product Search answers Cart's own token", async () => {
    const res = await call(product, { headers: { [SERVICE_TOKEN_HEADER]: signServiceToken(SERVICE_JWT_SECRET, 'cart') } }, PRODUCT_SEARCH_URL);

    // A random product doesn't exist, so: authenticated, then 404.
    expect(res.status).toBe(404);
  });

  it("Auth rejects a saved-address lookup that carries the customer's token but no service token", async () => {
    const { token } = await newCustomer();
    const saved = await call('/auth/addresses', { token, method: 'POST', body: ADDRESS });

    const without = await call(`/internal/addresses/${saved.body.id}`, { token }, AUTH_URL);
    const withToken = await call(
      `/internal/addresses/${saved.body.id}`,
      { token, headers: { [SERVICE_TOKEN_HEADER]: signServiceToken(SERVICE_JWT_SECRET, 'checkout') } },
      AUTH_URL,
    );

    expect(without.status).toBe(401);
    expect(withToken.status).toBe(200);
    expect(withToken.body).toMatchObject({ line1: ADDRESS.line1 });
  });
});
