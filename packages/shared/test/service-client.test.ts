import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';

import { SERVICE_TOKEN_HEADER } from '../src/auth.ts';
import { CircuitBreaker, ServiceCallError, createServiceClient } from '../src/service-client.ts';
import type { ServiceClientOptions } from '../src/service-client.ts';

/** What Node's fetch rejects with when nothing is listening. */
function refused(): TypeError {
  return new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
}

/** A fetch that never answers; it rejects only when its signal aborts. */
function hanging() {
  return vi.fn<typeof fetch>(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      }),
  );
}

function client(fetchFn: typeof fetch, options: Partial<ServiceClientOptions> = {}) {
  return createServiceClient({ service: 'cart', baseUrl: 'http://cart:3000', retryDelayMs: 0, fetch: fetchFn, ...options });
}

describe('createServiceClient', () => {
  it('sends the request to the service and returns its answer, whatever the status', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('nope', { status: 503 }));

    const res = await client(fetchFn).request('/cart?x=1', { method: 'POST', body: '{}' });

    expect(res.status).toBe(503);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0]?.[0]).toBe('http://cart:3000/cart?x=1');
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{}' });
  });

  it("identifies the caller with a fresh service token, alongside the request's own headers", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'));

    await client(fetchFn, { caller: { name: 'checkout', secret: 's3cret' } }).request('/x', {
      headers: { Authorization: 'Bearer customer' },
      requestId: 'req-1',
    });

    const headers = new Headers(fetchFn.mock.calls[0]?.[1]?.headers);
    expect((jwt.verify(headers.get(SERVICE_TOKEN_HEADER) ?? '', 's3cret') as jwt.JwtPayload).sub).toBe('checkout');
    expect(headers.get('Authorization')).toBe('Bearer customer');
    expect(headers.get('X-Request-Id')).toBe('req-1');
  });

  it('sends no service token when the caller has no secret', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'));

    await client(fetchFn, { caller: { name: 'checkout', secret: undefined } }).request('/x');

    expect(new Headers(fetchFn.mock.calls[0]?.[1]?.headers).has(SERVICE_TOKEN_HEADER)).toBe(false);
  });

  it('retries an idempotent request that could not reach the service', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValueOnce(refused()).mockResolvedValue(new Response('ok'));

    const res = await client(fetchFn).request('/x');

    expect(res.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('gives up after its retries with ServiceCallError "unreachable"', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(refused());

    const err = await client(fetchFn, { retries: 2 }).request('/x').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceCallError);
    expect(err).toMatchObject({ service: 'cart', reason: 'unreachable', message: 'cart: unreachable (ECONNREFUSED)' });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('never retries a non-idempotent request, which may already have taken effect', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(refused());

    await expect(client(fetchFn).request('/x', { method: 'POST' })).rejects.toMatchObject({ reason: 'unreachable' });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('times out a slow service without retrying it', async () => {
    const fetchFn = hanging();

    await expect(client(fetchFn, { timeoutMs: 20 }).request('/x')).rejects.toMatchObject({ reason: 'timeout' });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("passes the caller's own cancellation through, without counting it against the service", async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    const controller = new AbortController();
    const pending = client(hanging(), { breaker }).request('/x', { signal: controller.signal });

    controller.abort(new Error('client went away'));

    await expect(pending).rejects.toThrow('client went away');
    expect(breaker.state).toBe('closed');
  });

  it('fails fast with "circuit-open" once the service keeps failing', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(refused());
    const c = client(fetchFn, { retries: 0, breaker: new CircuitBreaker({ failureThreshold: 2 }) });

    await expect(c.request('/x')).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(c.request('/x')).rejects.toMatchObject({ reason: 'unreachable' });
    await expect(c.request('/x')).rejects.toMatchObject({ reason: 'circuit-open' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('counts any HTTP answer, even a 500, as the service being reachable', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 }));

    await client(fetchFn, { breaker }).request('/x');

    expect(breaker.state).toBe('closed');
  });
});

describe('CircuitBreaker', () => {
  function breakerAt(time: { now: number }) {
    return new CircuitBreaker({ failureThreshold: 3, openForMs: 1_000, now: () => time.now });
  }

  it('opens after the threshold of consecutive failures', () => {
    const b = breakerAt({ now: 0 });
    b.failed();
    b.failed();
    expect(b.state).toBe('closed');

    b.failed();

    expect(b.state).toBe('open');
    expect(b.tryAcquire()).toBe(false);
    expect(b.retryAfterMs).toBe(1_000);
  });

  it('starts counting again after a success', () => {
    const b = breakerAt({ now: 0 });
    b.failed();
    b.failed();
    b.succeeded();
    b.failed();
    b.failed();

    expect(b.state).toBe('closed');
  });

  it('lets one trial call through once the open period ends', () => {
    const time = { now: 0 };
    const b = breakerAt(time);
    for (let i = 0; i < 3; i++) b.failed();
    time.now = 1_000;

    expect(b.state).toBe('half-open');
    expect(b.tryAcquire()).toBe(true);
    // A second caller waits for the trial's outcome.
    expect(b.tryAcquire()).toBe(false);
  });

  it('closes when the trial call succeeds', () => {
    const time = { now: 0 };
    const b = breakerAt(time);
    for (let i = 0; i < 3; i++) b.failed();
    time.now = 1_000;
    b.tryAcquire();

    b.succeeded();

    expect(b.state).toBe('closed');
  });

  it('reopens straight away when the trial call fails', () => {
    const time = { now: 0 };
    const b = breakerAt(time);
    for (let i = 0; i < 3; i++) b.failed();
    time.now = 1_000;
    b.tryAcquire();

    b.failed();

    expect(b.state).toBe('open');
    expect(b.retryAfterMs).toBe(1_000);
  });

  it('lets another trial through when the trial call is abandoned', () => {
    const time = { now: 0 };
    const b = breakerAt(time);
    for (let i = 0; i < 3; i++) b.failed();
    time.now = 1_000;
    b.tryAcquire();

    b.abandoned();

    expect(b.tryAcquire()).toBe(true);
  });
});
