import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { UpstreamOptions } from '../src/app.ts';
import { servicesFromEnv } from '../src/services.ts';

const SERVICES = servicesFromEnv({
  AUTH_URL: 'http://auth:3000',
  PRODUCT_SEARCH_URL: 'http://product-search:3000',
  CART_URL: 'http://cart:3000',
  CHECKOUT_URL: 'http://checkout:3000',
});

/** What Node's fetch rejects with when nothing is listening. */
function refused(): TypeError {
  return new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
}

/** A fetch whose every answer is `respond`'s, recording what was sent. */
function upstream(respond: (url: URL, init: RequestInit) => Response | Promise<Response> = () => Response.json({ ok: true })) {
  return vi.fn<typeof fetch>(async (input, init = {}) => respond(new URL(String(input)), init));
}

function gateway(fetchFn: typeof fetch, upstreamOptions: UpstreamOptions = {}) {
  return createApp(dbUp(), { services: SERVICES, fetch: fetchFn, upstream: { retryDelayMs: 0, ...upstreamOptions } });
}

function sentHeaders(fetchFn: ReturnType<typeof upstream>, call = 0): Headers {
  return new Headers(fetchFn.mock.calls[call]?.[1]?.headers);
}

describe('routing', () => {
  it.each([
    ['/auth/login', 'auth'],
    ['/products?q=cheese&page=2', 'product-search'],
    ['/cart', 'cart'],
    ['/cart/items/abc', 'cart'],
    ['/checkout/summary', 'checkout'],
    ['/orders', 'checkout'],
    ['/orders/123/status', 'checkout'],
  ])('sends %s to %s, path and query unchanged', async (path, service) => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn)).get(path);

    expect(res.status).toBe(200);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`http://${service}:3000${path}`);
  });

  it.each([
    '/internal/products/00000000-0000-4000-b000-000000000008',
    '/internal/carts/00000000-0000-4000-c000-000000000001/clear',
    '/internal/addresses/00000000-0000-4000-a000-000000000001',
  ])('never exposes the service-to-service route %s', async (path) => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn)).get(path);

    expect(res.status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('answers paths no service owns with 404, without calling any service', async () => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn)).get('/carts');

    expect(res.status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('still serves its own endpoints', async () => {
    const res = await request(gateway(upstream())).get('/health');

    expect(res.text).toBe('ok');
  });
});

describe('forwarding', () => {
  it("forwards the method, body, and the client's headers", async () => {
    const fetchFn = upstream();

    await request(gateway(fetchFn))
      .post('/checkout/confirm')
      .set('Authorization', 'Bearer customer-token')
      .set('X-Cart-Session-Token', 'guest-token')
      .set('Idempotency-Key', '6f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44')
      .send({ summaryVersion: 'sv_1' });

    const init = fetchFn.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(Buffer.from(init?.body as Uint8Array).toString())).toEqual({ summaryVersion: 'sv_1' });
    const headers = sentHeaders(fetchFn);
    expect(headers.get('authorization')).toBe('Bearer customer-token');
    expect(headers.get('x-cart-session-token')).toBe('guest-token');
    expect(headers.get('idempotency-key')).toBe('6f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44');
    expect(headers.get('content-type')).toBe('application/json');
  });

  it("relays the service's status, headers, and body unchanged", async () => {
    const fetchFn = upstream(() =>
      Response.json(
        { error: { code: 'PRODUCT_NOT_FOUND', message: 'No such product' } },
        { status: 404, headers: { 'X-Cart-Session-Token': 'new-token', 'Idempotent-Replayed': 'true' } },
      ),
    );

    const res = await request(gateway(fetchFn)).post('/cart/items').send({});

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'PRODUCT_NOT_FOUND', message: 'No such product' } });
    expect(res.headers['x-cart-session-token']).toBe('new-token');
    expect(res.headers['idempotent-replayed']).toBe('true');
  });

  it('relays an empty 204', async () => {
    const res = await request(gateway(upstream(() => new Response(null, { status: 204 })))).delete('/cart/items/x');

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
  });

  it('never lets a client pose as a service or forge its forwarding headers', async () => {
    const fetchFn = upstream();

    await request(gateway(fetchFn))
      .get('/cart')
      .set('X-Service-Token', 'forged')
      .set('X-Forwarded-For', '10.0.0.1')
      .set('Forwarded', 'for=10.0.0.1');

    const headers = sentHeaders(fetchFn);
    expect(headers.has('x-service-token')).toBe(false);
    expect(headers.has('forwarded')).toBe(false);
    expect(headers.get('x-forwarded-for')).not.toContain('10.0.0.1');
    expect(headers.get('x-forwarded-for')).toBeTruthy();
  });

  it('gives each request an X-Request-Id, passed to the service and returned to the client', async () => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn)).get('/products');

    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sentHeaders(fetchFn).get('x-request-id')).toBe(id);
  });

  it("keeps the client's own X-Request-Id", async () => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn)).get('/products').set('X-Request-Id', 'trace-me');

    expect(res.headers['x-request-id']).toBe('trace-me');
    expect(sentHeaders(fetchFn).get('x-request-id')).toBe('trace-me');
  });

  it('rejects a body over the limit with 413, without calling the service', async () => {
    const fetchFn = upstream();

    const res = await request(gateway(fetchFn))
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(1_100_000) }));

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('service failures', () => {
  it('answers 502 DEPENDENCY_UNAVAILABLE, naming the service, when it cannot be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream(() => Promise.reject(refused()));

    const res = await request(gateway(fetchFn)).get('/cart');

    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: { code: 'DEPENDENCY_UNAVAILABLE', message: expect.any(String), details: { service: 'cart' } },
    });
    // A GET is retried before giving up.
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('recovers transparently when a retry gets through', async () => {
    let calls = 0;
    const fetchFn = upstream(() => (++calls === 1 ? Promise.reject(refused()) : Response.json({ items: [] })));

    const res = await request(gateway(fetchFn)).get('/products');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });

  it('does not retry a POST, which may already have taken effect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream(() => Promise.reject(refused()));

    const res = await request(gateway(fetchFn)).post('/checkout/confirm').send({});

    expect(res.status).toBe(502);
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('answers 504 GATEWAY_TIMEOUT when the service is too slow', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );

    const res = await request(gateway(fetchFn, { timeoutMs: 20 })).get('/orders');

    expect(res.status).toBe(504);
    expect(res.body.error).toMatchObject({ code: 'GATEWAY_TIMEOUT', details: { service: 'checkout' } });
  });

  it('opens the circuit after repeated failures: 503 with Retry-After, without calling the service', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream(() => Promise.reject(refused()));
    const app = gateway(fetchFn, { retries: 0, failureThreshold: 2, openForMs: 30_000 });

    await request(app).get('/cart');
    await request(app).get('/cart');
    fetchFn.mockClear();
    const res = await request(app).get('/cart');

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', details: { service: 'cart' } });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("keeps one service's failures from affecting the others", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream((url) => (url.hostname === 'cart' ? Promise.reject(refused()) : Response.json({ ok: true })));
    const app = gateway(fetchFn, { retries: 0, failureThreshold: 1 });

    await request(app).get('/cart');
    const res = await request(app).get('/products');

    expect(res.status).toBe(200);
  });

  it("reports each service's circuit state in /health/services", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = upstream((url) =>
      url.hostname === 'cart' && url.pathname.startsWith('/cart') ? Promise.reject(refused()) : new Response('ok'),
    );
    const app = gateway(fetchFn, { retries: 0, failureThreshold: 1 });
    await request(app).get('/cart');

    const res = await request(app).get('/health/services');

    const circuits = Object.fromEntries(
      (res.body.services as { service: string; circuit: string }[]).map((s) => [s.service, s.circuit]),
    );
    expect(circuits).toEqual({ auth: 'closed', 'product-search': 'closed', cart: 'open', checkout: 'closed' });
  });
});
