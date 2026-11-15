import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.ts';
import { forwardedFor, resolveRoute, resolveWebRoute } from '../src/proxy.ts';
import type { Service } from '../src/services.ts';

import { startFakeDownstream, unusedUrl } from './downstream.ts';
import type { FakeDownstream } from './downstream.ts';
import { fakeServices } from './fake-services.ts';

// Gateway request routing, header forwarding, CORS, and rate limiting
// (SDD §4.5.1) against real fake downstream servers. Covers STP v1.1 §13.5
// (TC-INT-008 and TC-INT-009, partial), §13.6 (TC-SEC-010), and §13.3
// (TC-CART-011, partial); see docs/stp.md.

const NAMES = ['auth', 'product-search', 'cart', 'checkout', 'web'] as const;
const downstream = {} as Record<(typeof NAMES)[number], FakeDownstream>;
let services: Service[];

beforeAll(async () => {
  for (const name of NAMES) downstream[name] = await startFakeDownstream(name);
  services = NAMES.map((name) => ({ name, url: downstream[name].url }));
});

afterAll(async () => {
  await Promise.all(NAMES.map((name) => downstream[name].close()));
});

beforeEach(() => {
  for (const name of NAMES) {
    downstream[name].received.length = 0;
    downstream[name].reply();
  }
});

const app = () => createApp({ services });

function totalReceived(): number {
  return NAMES.reduce((sum, name) => sum + downstream[name].received.length, 0);
}

// Routing table per SDD §4.5.1. Not an STP v1.1 test case (STP §12 risk:
// gateway routing is exercised by running the suites through the Gateway).
describe('routing table', () => {
  it.each([
    ['POST', '/auth/login', 'auth'],
    ['GET', '/auth/profile', 'auth'],
    ['GET', '/products?query=milk&page=2', 'product-search'],
    ['GET', '/products/featured?limit=5', 'product-search'],
    ['GET', '/products/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11', 'product-search'],
    ['GET', '/categories', 'product-search'],
    ['GET', '/categories/abc?parentId=x', 'product-search'],
    ['GET', '/cart', 'cart'],
    ['PATCH', '/cart/items/123', 'cart'],
    ['POST', '/checkout/address', 'checkout'],
    ['GET', '/checkout/summary', 'checkout'],
    ['GET', '/orders?page=1', 'checkout'],
    ['GET', '/orders/abc/status', 'checkout'],
  ] as const)('%s /api%s goes to %s as %s, with the same method and query', async (method, path, name) => {
    const res = await request(app())[method.toLowerCase() as 'get'](`/api${path}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ service: name, method, url: path });
    expect(totalReceived()).toBe(1);
  });

  it.each(['/api/authx', '/API/auth/login', '/api/cartx', '/api/product', '/api', '/api/', '/api/users', '/apix/cart'])(
    'does not route %s to an API service',
    async (path) => {
      const res = await request(app()).post(path);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
      expect(totalReceived()).toBe(0);
    },
  );

  it.each(['/api/authx', '/api', '/api/users'])(
    'answers GET %s itself (404) rather than sending an /api path to the web service',
    async (path) => {
      const res = await request(app()).get(path);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
      expect(totalReceived()).toBe(0);
    },
  );
});

// The storefront's pages: every GET/HEAD outside /api goes to the web
// service, unprefixed. Not an STP v1.1 test case.
describe('web pages', () => {
  it.each(['/', '/index.html', '/assets/index-abc123.js', '/?q=milk', '/cart', '/auth/login', '/orders/1'])(
    'sends GET %s to the web service unchanged',
    async (path) => {
      const res = await request(app()).get(path);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ service: 'web', method: 'GET', url: path });
      expect(totalReceived()).toBe(1);
    },
  );

  it('passes the page back with its Content-Type', async () => {
    downstream.web.reply({ headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<!doctype html><title>FreshCart</title>' });

    const res = await request(app()).get('/');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.text).toContain('FreshCart');
  });

  it('passes the web service 404 for a missing file back', async () => {
    downstream.web.reply({ status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"RESOURCE_NOT_FOUND"}}' });

    const res = await request(app()).get('/nope.js');

    expect(res.status).toBe(404);
    expect(downstream.web.received).toHaveLength(1);
  });

  it('answers HEAD without a body', async () => {
    const res = await request(app()).head('/');

    expect(res.status).toBe(200);
    expect(downstream.web.received[0]).toMatchObject({ method: 'HEAD', url: '/' });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('does not send %s to the web service (404)', async (method) => {
    const res = await request(app())[method.toLowerCase() as 'post']('/').send({ x: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
    expect(totalReceived()).toBe(0);
  });

  it('returns 404 for pages when no web service is configured', async () => {
    const res = await request(createApp({ services: services.filter((s) => s.name !== 'web') })).get('/');

    expect(res.status).toBe(404);
    expect(totalReceived()).toBe(0);
  });

  it('returns 502 DEPENDENCY_UNAVAILABLE when the web service is unreachable', async () => {
    const down = await unusedUrl();
    const svc = services.map((s) => (s.name === 'web' ? { ...s, url: down } : s));

    const res = await request(createApp({ services: svc })).get('/');

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});

// STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints (AUTH-INT-01,
// CART-INT-01, PCAT-INT-01, CHK-INT-01) are not reachable through the API
// Gateway (404 RESOURCE_NOT_FOUND). (partial: the Gateway side; the
// X-Internal-Key checks are covered in each service's tests)
describe('internal routes', () => {
  it.each([
    ['GET', '/internal/auth/addresses/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11'],
    ['GET', '/internal/carts/current'],
    ['GET', '/internal/products/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11'],
    ['POST', '/internal/orders/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11/status'],
    ['GET', '/api/internal/auth/addresses/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11'],
    ['GET', '/api/internal/carts/current'],
    ['POST', '/api/internal/orders/0b7b2b3e-2f8e-4a51-9d55-0e7f1d3c1a11/status'],
  ] as const)('%s %s returns 404 RESOURCE_NOT_FOUND and reaches no service', async (method, path) => {
    const res = await request(app())
      [method.toLowerCase() as 'get'](path)
      .set('X-Internal-Key', 'guessed-key')
      .set('Authorization', 'Bearer x');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'The requested resource does not exist.', details: {} },
    });
    expect(totalReceived()).toBe(0);
  });

  it.each([
    '/api/auth/../internal/auth/addresses/1',
    '/api/auth/%2e%2e/internal/auth/addresses/1',
    '/api/products/./../internal/products/1',
    '/api/cart/%2E%2E/%2e%2E/internal/carts/current',
    '/api/cart/../../internal/carts/current',
    '/api//internal/carts/current',
    '//internal/carts/current',
    '//api/cart',
    'http://cart:3000/internal/carts/current',
    'http://cart:3000/api/cart',
  ])('resolves %s to no route (dot segments and host forms cannot reach /internal)', (target) => {
    const all = [
      { name: 'auth', url: 'http://a' },
      { name: 'cart', url: 'http://c' },
      { name: 'product-search', url: 'http://p' },
      { name: 'web', url: 'http://w' },
    ];
    expect(resolveRoute(target, all)).toBeUndefined();
    expect(resolveWebRoute(target, all)).toBeUndefined();
  });

  it('normalizes before matching: /api/../cart is the /cart page, not the cart API', () => {
    const all = [{ name: 'cart', url: 'http://c' }, { name: 'web', url: 'http://w' }];

    // Normalized to /cart: outside /api, so it's a page, not the cart API.
    expect(resolveRoute('/api/../cart', all)).toBeUndefined();
    expect(resolveWebRoute('/api/../cart', all)).toMatchObject({ service: { name: 'web' }, target: '/cart' });
  });

  it('never forwards a client-supplied X-Internal-Key to a routed service', async () => {
    await request(app()).get('/api/cart').set('X-Internal-Key', 'guessed-key');

    expect(downstream.cart.received[0]!.headers['x-internal-key']).toBeUndefined();
  });
});

// Header and body forwarding per SDD §4.5.1. Not an STP v1.1 test case.
describe('forwarding', () => {
  it('forwards the raw body and Authorization, X-Cart-Session-Token, Idempotency-Key, Content-Type; appends X-Forwarded-For', async () => {
    const raw = '{"paymentToken": "tok_1",  "x": [1, 2]}';
    await request(app())
      .post('/api/checkout/confirm?debug=1')
      .set('Authorization', 'Bearer abc.def.ghi')
      .set('X-Cart-Session-Token', 'guest-token')
      .set('Idempotency-Key', 'key-123')
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', '203.0.113.9')
      .set('Cookie', 'session=1')
      .send(raw);

    const got = downstream.checkout.received[0]!;
    expect(got).toMatchObject({ method: 'POST', url: '/checkout/confirm?debug=1', body: raw });
    expect(got.headers).toMatchObject({
      authorization: 'Bearer abc.def.ghi',
      'x-cart-session-token': 'guest-token',
      'idempotency-key': 'key-123',
      'content-type': 'application/json',
    });
    expect(got.headers['x-forwarded-for']).toMatch(/^203\.0\.113\.9, (::ffff:)?127\.0\.0\.1$/);
    expect(got.headers.cookie).toBeUndefined();
  });

  it('sets X-Forwarded-For to the client IP when the client sent none', async () => {
    await request(app()).get('/api/products');

    expect(downstream['product-search'].received[0]!.headers['x-forwarded-for']).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
  });

  it('passes back status, body, Content-Type, Location, X-Cart-Session-Token, Idempotent-Replayed, Server-Timing only', async () => {
    downstream.checkout.reply({
      status: 201,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        location: '/orders/42',
        'x-cart-session-token': 'new-token',
        'idempotent-replayed': 'true',
        'server-timing': 'gateway;dur=12',
        'set-cookie': 'tracking=1',
        'x-internal-debug': 'secret',
      },
      body: '{"orderId":"42"}',
    });

    const res = await request(app()).post('/api/checkout/confirm').send({});

    expect(res.status).toBe(201);
    expect(res.text).toBe('{"orderId":"42"}');
    expect(res.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      location: '/orders/42',
      'x-cart-session-token': 'new-token',
      'idempotent-replayed': 'true',
      'server-timing': 'gateway;dur=12',
    });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['x-internal-debug']).toBeUndefined();
  });

  it('passes an error status and its envelope through unchanged', async () => {
    const envelope = { error: { code: 'INSUFFICIENT_INVENTORY', message: 'x', details: { productIds: ['p1'] } } };
    downstream.cart.reply({ status: 409, headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope) });

    const res = await request(app()).post('/api/cart/items').send({ productId: 'p1', quantity: 9 });

    expect(res.status).toBe(409);
    expect(res.body).toEqual(envelope);
  });

  it('passes a 204 back with no body', async () => {
    downstream.auth.reply({ status: 204 });

    const res = await request(app()).post('/api/auth/logout').send({ refreshToken: 'r' });

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
  });

  it('does not forward a body on GET', async () => {
    await request(app()).get('/api/cart');

    expect(downstream.cart.received[0]!.body).toBe('');
  });
});

// STP TC-INT-009 (SRS §3.6.1): Verify that when the Auth, Cart, or Product
// Search Service is unreachable, dependent requests return 502
// DEPENDENCY_UNAVAILABLE and change no state. (partial: the Gateway's answer
// when the routed service itself is unreachable or does not answer in time)
describe('downstream unavailable', () => {
  it.each(['auth', 'product-search', 'cart', 'checkout'])(
    'returns 502 DEPENDENCY_UNAVAILABLE when %s is unreachable',
    async (name) => {
      const down = await unusedUrl();
      const svc = services.map((s) => (s.name === name ? { ...s, url: down } : s));
      const path = { auth: '/api/auth/login', 'product-search': '/api/products', cart: '/api/cart', checkout: '/api/orders' }[name]!;

      const res = await request(createApp({ services: svc })).get(path);

      expect(res.status).toBe(502);
      expect(res.body).toEqual({
        error: {
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'A required service is temporarily unavailable.',
          details: {},
        },
      });
    },
  );

  it('returns 502 when the service does not answer within the timeout', async () => {
    const hanging = createApp({
      services: [{ name: 'cart', url: 'http://cart:3000' }],
      fetch: fakeServices({ cart: 'hang' }),
      proxyTimeoutMs: 50,
    });

    const res = await request(hanging).get('/api/cart');

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});

// STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
// token receives a new token in the X-Cart-Session-Token response header
// (readable by the web client) ... (partial: the Gateway's CORS policy exposes
// X-Cart-Session-Token to browser scripts, D26 / Cart ICD §4)
describe('CORS', () => {
  it('exposes X-Cart-Session-Token on routed responses', async () => {
    downstream.cart.reply({ status: 201, headers: { 'x-cart-session-token': 't' }, body: '{}' });

    const res = await request(app()).post('/api/cart/items').set('Origin', 'https://shop.example').send({});

    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-expose-headers']).toBe('X-Cart-Session-Token');
    expect(res.headers['x-cart-session-token']).toBe('t');
  });

  it('answers a preflight itself, allowing the request headers the client asks for', async () => {
    const res = await request(app())
      .options('/api/cart/items')
      .set('Origin', 'https://shop.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,x-cart-session-token,idempotency-key');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-headers']).toBe(
      'authorization,content-type,x-cart-session-token,idempotency-key',
    );
    expect(totalReceived()).toBe(0);
  });
});

// STP TC-SEC-010 (SRS §3.6.3): Verify the API Gateway's rate limiting returns
// 429 RATE_LIMITED when the configured rate is exceeded on public endpoints.
describe('rate limiting', () => {
  it('answers 429 RATE_LIMITED with Retry-After once a source IP exceeds the limit', async () => {
    const limited = createApp({ services, rateLimit: { max: 3, windowMs: 60_000 } });

    for (let i = 0; i < 3; i++) expect((await request(limited).get('/api/products')).status).toBe(200);
    const res = await request(limited).get('/api/cart');

    expect(res.status).toBe(429);
    expect(res.body).toEqual({
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', details: {} },
    });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(totalReceived()).toBe(3);
  });

  it('allows requests again once the window has passed', async () => {
    let t = 1_000_000;
    const limited = createApp({ services, rateLimit: { max: 1, windowMs: 1_000 }, now: () => t });

    expect((await request(limited).get('/api/products')).status).toBe(200);
    expect((await request(limited).get('/api/products')).status).toBe(429);
    t += 1_000;
    expect((await request(limited).get('/api/products')).status).toBe(200);
  });

  it('does not count or limit /health, /ready, /health/services, web pages, or unrouted paths', async () => {
    const limited = createApp({ services, rateLimit: { max: 1, windowMs: 60_000 }, fetch: fakeServices() });

    for (const path of ['/health', '/ready', '/health/services', '/', '/assets/app.js', '/internal/carts/current', '/api/nope']) {
      for (let i = 0; i < 3; i++) expect((await request(limited).get(path)).status).not.toBe(429);
    }
    expect((await request(limited).get('/api/products')).status).toBe(200);
  });

  it('sets no RateLimit headers on web pages', async () => {
    const res = await request(app()).get('/');

    expect(res.status).toBe(200);
    expect(res.headers['ratelimit-limit']).toBeUndefined();
  });

  it('defaults to 100 requests per window', async () => {
    // One listening server for all 101 requests (supertest would otherwise
    // start one per request), and room for a loaded machine.
    const server = createApp({ services, fetch: async () => new Response('{}') }).listen(0, '127.0.0.1');
    try {
      for (let i = 0; i < 100; i++) expect((await request(server).get('/api/products')).status).toBe(200);
      expect((await request(server).get('/api/products')).status).toBe(429);
    } finally {
      server.close();
    }
  }, 30_000);
});

// X-Forwarded-For construction. Not an STP v1.1 test case.
describe('forwardedFor', () => {
  it('appends the client IP to an existing chain', () => {
    expect(forwardedFor('1.1.1.1, 2.2.2.2', '3.3.3.3')).toBe('1.1.1.1, 2.2.2.2, 3.3.3.3');
    expect(forwardedFor(['1.1.1.1', '2.2.2.2'], '3.3.3.3')).toBe('1.1.1.1, 2.2.2.2, 3.3.3.3');
    expect(forwardedFor(undefined, '3.3.3.3')).toBe('3.3.3.3');
    expect(forwardedFor(undefined, undefined)).toBeUndefined();
  });
});
