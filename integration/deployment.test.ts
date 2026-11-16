import { randomUUID } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

// End-to-end tests against the running dev deployment, every request through
// the API Gateway (SDD v1.2 §4.5.1). Covers STP v1.1 §13.5 (TC-INT-007;
// TC-INT-008, partial), §13.3 (TC-CART-011, partial), and the STP §12 risk
// "client-facing tests run directly against a service bypass Gateway
// behavior" with a register -> login -> search -> cart -> checkout flow; see
// docs/stp.md.

// Where the deployed gateway is. The default works from the dev container
// while `npm run integrate` is up; from the host use http://localhost:8080.
// CI or Kubernetes can point this elsewhere.
const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://gateway:3000';

/** The parts of GET /health/services' response these tests look at. */
interface HealthServicesBody {
  status: 'ok' | 'degraded';
  services: { service: string; live: boolean; ready: boolean; error?: string }[];
}

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${GATEWAY_URL}${path}`, { signal: AbortSignal.timeout(10_000), ...init });
}

const get = (path: string, headers: Record<string, string> = {}) => call(path, { headers });

function send(method: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return call(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** The response's JSON, with the status and body in the message when it isn't `status`. */
async function expectJson<T = Record<string, unknown>>(res: Response, status: number): Promise<T> {
  const text = await res.text();
  expect(res.status, `${res.url} -> ${res.status} ${text}`).toBe(status);
  return (text ? JSON.parse(text) : {}) as T;
}

beforeAll(async () => {
  try {
    await get('/health');
  } catch {
    throw new Error(
      `Can't reach the gateway at ${GATEWAY_URL}. Start the dev deployment first: npm run integrate`,
    );
  }
});

// STP TC-INT-007 (SRS §2.1, §3.5): Verify ... the Gateway's own /health and
// /ready report only the Gateway process (/ready does not depend on the
// database).
describe('gateway', () => {
  it('is live', async () => {
    const res = await get('/health');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('is ready', async () => {
    const res = await get('/ready');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('up');
  });
});

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the API Gateway's GET
// /health/services aggregates the /health and /ready status of every service
// and reports a stopped service as unhealthy. (partial: all four deployed
// services reported live and ready; a stopped service is covered by the
// gateway's unit tests)
describe('GET /health/services', () => {
  it('reports every domain service live and ready', async () => {
    const res = await get('/health/services');
    const body = (await res.json()) as HealthServicesBody;

    // On failure, show which service is unhappy rather than just "503 != 200".
    expect(body, JSON.stringify(body, null, 2)).toMatchObject({ status: 'ok' });
    expect(res.status).toBe(200);
    expect(body.services.map((s) => s.service)).toEqual(['auth', 'product-search', 'cart', 'checkout', 'web']);
    for (const service of body.services) {
      expect(service, service.service).toMatchObject({ live: true, ready: true });
    }
  });
});

// STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints (AUTH-INT-01,
// CART-INT-01, PCAT-INT-01, CHK-INT-01) are not reachable through the API
// Gateway (404 RESOURCE_NOT_FOUND). (partial: the Gateway side, against the
// deployed services, even with a guessed X-Internal-Key)
describe('internal routes through the gateway', () => {
  const id = '00000000-0000-4000-b000-000000000001';
  it.each([
    ['GET', `/internal/auth/addresses/${id}`],
    ['GET', '/internal/carts/current'],
    ['GET', `/internal/products/${id}`],
    ['POST', `/internal/orders/${id}/status`],
    ['GET', `/api/internal/products/${id}`],
    ['GET', '/api/internal/carts/current'],
  ])('%s %s returns 404 RESOURCE_NOT_FOUND', async (method, path) => {
    const res = await call(path, { method, headers: { 'X-Internal-Key': 'guessed' } });
    const body = await expectJson<{ error: { code: string } }>(res, 404);

    expect(body.error.code).toBe('RESOURCE_NOT_FOUND');
  });
});

// The storefront through the gateway: everything outside /api comes from the
// web service. Not an STP v1.1 test case.
describe('storefront pages through the gateway', () => {
  it('serves the page at /', async () => {
    const res = await get('/');
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('<div id="root">');
  });

  it("serves the page's script", async () => {
    const html = await (await get('/')).text();
    const script = /<script[^>]+src="([^"]+)"/.exec(html)?.[1];
    expect(script, 'no <script src> in the page').toBeDefined();

    const res = await get(script!);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
  });

  it('does not serve the API without /api', async () => {
    const res = await get('/products');

    expect(res.status).toBe(404);
  });
});

const ADDRESS = {
  line1: '12 Orchard Lane',
  city: 'Springfield',
  region: 'IL',
  postalCode: '62704',
  country: 'US',
};

/** The first product a PCAT-EXT-01 search finds. */
async function findProduct(query: string): Promise<string> {
  const body = await expectJson<{ items: { id: string }[] }>(
    await get(`/api/products?query=${encodeURIComponent(query)}`),
    200,
  );
  expect(body.items.length).toBeGreaterThan(0);
  return body.items[0]!.id;
}

/** CHK-EXT-01, 03, 04, 05 with the given credential headers; returns the 201 confirmation. */
async function checkOut(auth: Record<string, string>, extra: Record<string, unknown> = {}) {
  await expectJson(await send('POST', '/api/checkout/address', { address: ADDRESS, ...extra }, auth), 200);
  await expectJson(
    await send('POST', '/api/checkout/payment-method', { method: 'CARD', paymentToken: 'tok_visa' }, auth),
    200,
  );
  const summary = await expectJson<{ summaryVersion: string }>(await get('/api/checkout/summary', auth), 200);
  const res = await send(
    'POST',
    '/api/checkout/confirm',
    { summaryVersion: summary.summaryVersion },
    { ...auth, 'Idempotency-Key': randomUUID() },
  );
  return { res, body: await expectJson<{ orderId: string; status: string }>(res, 201) };
}

// End-to-end flows through the Gateway (STP §12: run the client-facing flow
// through the Gateway, not only against each service). Not an STP v1.1 test
// case on its own; exercises routing and header forwarding both ways.
describe('shopping through the gateway', () => {
  it('register -> login -> search -> add to cart -> check out -> view the order', async () => {
    const email = `it-${randomUUID()}@example.com`;
    const password = 'Gr0cery!Run';

    await expectJson(await send('POST', '/api/auth/register', { email, password, displayName: 'Integration' }), 201);
    const login = await expectJson<{ accessToken: string }>(await send('POST', '/api/auth/login', { email, password }), 200);
    const auth = { Authorization: `Bearer ${login.accessToken}` };

    const productId = await findProduct('banana');
    const cart = await expectJson<{ items: { productId: string; quantity: number }[] }>(
      await send('POST', '/api/cart/items', { productId, quantity: 1 }, auth),
      201,
    );
    expect(cart.items).toEqual([expect.objectContaining({ productId, quantity: 1 })]);

    const { res, body } = await checkOut(auth);
    expect(body.status).toBe('PLACED');
    expect(res.headers.get('location')).toContain(body.orderId);

    const order = await expectJson<{ orderId?: string; id?: string }>(await get(`/api/orders/${body.orderId}`, auth), 200);
    expect(order.orderId ?? order.id).toBe(body.orderId);
  });

  // STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
  // token receives a new token in the X-Cart-Session-Token response header
  // (readable by the web client), that resending it returns the same cart ...
  // (partial: through the Gateway, with its CORS policy exposing the header)
  it('guest: the cart session token comes back through the gateway and checks out', async () => {
    const productId = await findProduct('cheddar');
    const first = await send('POST', '/api/cart/items', { productId, quantity: 1 }, { Origin: 'https://shop.example' });
    await expectJson(first, 201);
    const token = first.headers.get('x-cart-session-token');
    expect(token).toBeTruthy();
    expect(first.headers.get('access-control-expose-headers')).toBe('X-Cart-Session-Token');

    const guest = { 'X-Cart-Session-Token': token! };
    const cart = await expectJson<{ items: { productId: string }[] }>(await get('/api/cart', guest), 200);
    expect(cart.items.map((i) => i.productId)).toEqual([productId]);

    const { body } = await checkOut(guest, { contactEmail: 'guest@example.com' });
    expect(body.status).toBe('PLACED');
  });
});
