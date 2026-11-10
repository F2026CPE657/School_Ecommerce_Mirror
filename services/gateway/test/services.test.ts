import { afterEach, describe, expect, it, vi } from 'vitest';

import { SERVICE_TIMEOUT_MS, checkHealth, servicesFromEnv } from '../src/services.ts';

import { fakeServices } from './fake-services.ts';

// Gateway downstream-service configuration and per-service health probes.
// Covers STP v1.1 §13.5 (TC-INT-007, partial) and §13.12 (TC-PORT-002,
// partial); see docs/stp.md.

const CART = { name: 'cart', url: 'http://cart:3000' };

// STP TC-PORT-002 (SRS §3.5, §3.6.5): Verify all environment-specific
// configuration (connection strings, keys, credentials, ports) is supplied
// through environment variables. (partial: the gateway's downstream service
// URLs are read from environment variables, with dev-container defaults)
describe('servicesFromEnv', () => {
  it('defaults to each service on its dev-container port', () => {
    expect(servicesFromEnv({})).toEqual([
      { name: 'auth', url: 'http://localhost:3001' },
      { name: 'product-search', url: 'http://localhost:3002' },
      { name: 'cart', url: 'http://localhost:3003' },
      { name: 'checkout', url: 'http://localhost:3004' },
      { name: 'web', url: 'http://localhost:3005' },
    ]);
  });

  it('reads each URL from its environment variable', () => {
    const services = servicesFromEnv({
      AUTH_URL: 'http://auth:3000',
      PRODUCT_SEARCH_URL: 'http://product-search:3000',
      CART_URL: 'http://cart:3000',
      CHECKOUT_URL: 'http://checkout:3000',
      WEB_URL: 'http://web:3000',
    });

    expect(services.map((s) => s.url)).toEqual([
      'http://auth:3000',
      'http://product-search:3000',
      'http://cart:3000',
      'http://checkout:3000',
      'http://web:3000',
    ]);
  });
});

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the API Gateway's /health and /ready
// aggregate the status of every service and report a stopped service as
// unhealthy. (partial: probing one service; not-ready, down, and timed-out
// services are reported as not live/ready)
describe('checkHealth', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports a healthy service as live and ready, with no error', async () => {
    const result = await checkHealth(CART, fakeServices());

    expect(result).toEqual({ service: 'cart', live: true, ready: true, latencyMs: expect.any(Number) });
    expect(result).not.toHaveProperty('error');
  });

  it('calls /health and /ready, each with a timeout signal', async () => {
    const fetchFn = fakeServices();
    await checkHealth(CART, fetchFn);

    expect(fetchFn).toHaveBeenCalledWith('http://cart:3000/health', { signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenCalledWith('http://cart:3000/ready', { signal: expect.any(AbortSignal) });
  });

  it('reports live but not ready when /ready fails (e.g. database unreachable)', async () => {
    const result = await checkHealth(CART, fakeServices({ cart: 'not-ready' }));

    expect(result).toMatchObject({ live: true, ready: false, error: '/ready: HTTP 503' });
  });

  it('reports neither live nor ready when nothing is listening', async () => {
    const result = await checkHealth(CART, fakeServices({ cart: 'down' }));

    expect(result).toMatchObject({ live: false, ready: false, error: '/health: ECONNREFUSED' });
  });

  it('gives up after SERVICE_TIMEOUT_MS and reports a timeout', async () => {
    vi.useFakeTimers();
    const pending = checkHealth(CART, fakeServices({ cart: 'hang' }));
    await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS);

    expect(await pending).toEqual({
      service: 'cart',
      live: false,
      ready: false,
      latencyMs: SERVICE_TIMEOUT_MS,
      error: '/health: timed out',
    });
  });

  // Checks the two probes run in parallel. Not an STP v1.1 test case.
  it('checks /health and /ready in parallel, so latency is one round trip', async () => {
    vi.useFakeTimers();
    const pending = checkHealth(CART, fakeServices({}, { delayMs: 50 }));
    await vi.advanceTimersByTimeAsync(50);

    expect((await pending).latencyMs).toBe(50);
  });
});
