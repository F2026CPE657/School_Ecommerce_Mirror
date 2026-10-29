import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.ts';
import type { Service } from '../src/services.ts';

import { fakeServices } from './fake-services.ts';

// Gateway app tests: health endpoints and the GET /health/services
// aggregation. Covers STP v1.1 §13.5 (TC-INT-007); see docs/stp.md. Routing,
// rate limiting, CORS, and TLS are in proxy.test.ts and tls.test.ts.

const SERVICES: Service[] = [
  { name: 'auth', url: 'http://auth:3000' },
  { name: 'cart', url: 'http://cart:3000' },
];

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the Gateway's own /health and /ready
// report only the Gateway process (/ready does not depend on the database).
describe('health endpoints', () => {
  it('answers GET /health', async () => {
    const res = await request(createApp()).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('answers GET /ready without a database or any downstream service', async () => {
    const fetchFn = fakeServices({ auth: 'down', cart: 'down' });
    const res = await request(createApp({ services: SERVICES, fetch: fetchFn })).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the API Gateway's GET
// /health/services aggregates the /health and /ready status of every service
// and reports a stopped service as unhealthy (faked services; a not-ready or
// down service yields 503 "degraded").
describe('GET /health/services', () => {
  it('returns 200 and status ok when every service is live and ready', async () => {
    const app = createApp({ services: SERVICES, fetch: fakeServices() });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      services: [
        { service: 'auth', live: true, ready: true, latencyMs: expect.any(Number) },
        { service: 'cart', live: true, ready: true, latencyMs: expect.any(Number) },
      ],
    });
  });

  it('returns 503, status degraded, and every service state when one is not ready', async () => {
    const app = createApp({ services: SERVICES, fetch: fakeServices({ cart: 'not-ready' }) });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'degraded',
      services: [
        { service: 'auth', live: true, ready: true, latencyMs: expect.any(Number) },
        { service: 'cart', live: true, ready: false, latencyMs: expect.any(Number), error: '/ready: HTTP 503' },
      ],
    });
  });

  it('returns 503 when a service is down entirely', async () => {
    const app = createApp({ services: SERVICES, fetch: fakeServices({ auth: 'down' }) });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(503);
    expect(res.body.services[0]).toMatchObject({ service: 'auth', live: false, error: '/health: ECONNREFUSED' });
  });

  // Checks the probes run concurrently. Not an STP v1.1 test case.
  it('checks every service at the same time, not one after another', async () => {
    const fetchFn = fakeServices({}, { delayMs: 20 });
    await request(createApp({ services: SERVICES, fetch: fetchFn })).get('/health/services');

    // 2 services x (/health + /ready), all in flight together.
    expect(fetchFn.maxInFlight()).toBe(4);
  });

  // Checks the empty-configuration case. Not an STP v1.1 test case.
  it('returns 200 and an empty list when no services are configured', async () => {
    const res = await request(createApp()).get('/health/services');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', services: [] });
  });

  // STP TC-INT-007: the gateway's own liveness must not depend on other
  // services, or a Cart outage would make Kubernetes restart the gateway too.
  it("does not affect the gateway's own /health, even with every service down", async () => {
    const fetchFn = fakeServices({ auth: 'down', cart: 'down' });
    const app = createApp({ services: SERVICES, fetch: fetchFn });

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

// Checks unrouted paths return the 404 RESOURCE_NOT_FOUND envelope. Not an
// STP v1.1 test case (internal paths: TC-INT-008 in proxy.test.ts).
describe('unknown routes', () => {
  it('returns the 404 RESOURCE_NOT_FOUND envelope', async () => {
    const res = await request(createApp()).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'The requested resource does not exist.', details: {} },
    });
  });
});
