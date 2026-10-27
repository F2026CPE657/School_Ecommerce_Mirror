import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbDown, dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { Service } from '../src/services.ts';

import { fakeServices } from './fake-services.ts';

// Gateway app tests. Covers STP v1.1 §13.5 (TC-INT-007, partial) for the
// /health/services aggregation route; see docs/stp.md. The remaining blocks
// check route mounting and dev scaffolding and are not STP test cases.

const SAMPLE_USERS = [
  {
    id: 1,
    email: 'dev@example.com',
    username: 'Dev User',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

// Checks the shared /health and /ready routes are mounted on the gateway.
// Not an STP v1.1 test case.
describe('health endpoints', () => {
  // Behavior is covered in packages/shared; this only checks they're mounted.
  it('mounts GET /health', async () => {
    const res = await request(createApp(dbUp())).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('mounts GET /ready', async () => {
    const res = await request(createApp(dbUp())).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

const SERVICES: Service[] = [
  { name: 'auth', url: 'http://auth:3000' },
  { name: 'cart', url: 'http://cart:3000' },
];

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the API Gateway's /health and /ready
// aggregate the status of every service and report a stopped service as
// unhealthy. (partial: aggregation is exposed at GET /health/services against
// faked services; a not-ready or down service yields 503 "degraded")
describe('GET /health/services', () => {
  it('returns 200 and status ok when every service is live and ready', async () => {
    const app = createApp(dbUp(), { services: SERVICES, fetch: fakeServices() });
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
    const app = createApp(dbUp(), { services: SERVICES, fetch: fakeServices({ cart: 'not-ready' }) });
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
    const app = createApp(dbUp(), { services: SERVICES, fetch: fakeServices({ auth: 'down' }) });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(503);
    expect(res.body.services[0]).toMatchObject({ service: 'auth', live: false, error: '/health: ECONNREFUSED' });
  });

  // Checks the probes run concurrently. Not an STP v1.1 test case.
  it('checks every service at the same time, not one after another', async () => {
    const fetchFn = fakeServices({}, { delayMs: 20 });
    await request(createApp(dbUp(), { services: SERVICES, fetch: fetchFn })).get('/health/services');

    // 2 services x (/health + /ready), all in flight together.
    expect(fetchFn.maxInFlight()).toBe(4);
  });

  // Checks the empty-configuration case. Not an STP v1.1 test case.
  it('returns 200 and an empty list when no services are configured', async () => {
    const res = await request(createApp(dbUp())).get('/health/services');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', services: [] });
  });

  // Not an STP v1.1 test case (TC-INT-007 places aggregation on /health; the
  // design deliberately keeps it off the gateway's own liveness probe).
  // The design rule behind this route: the gateway's own liveness must not
  // depend on other services, or a Cart outage would make Kubernetes restart
  // the gateway too.
  it("does not affect the gateway's own /health, even with every service down", async () => {
    const fetchFn = fakeServices({ auth: 'down', cart: 'down' });
    const app = createApp(dbUp(), { services: SERVICES, fetch: fetchFn });

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

// Checks the dev-scaffold users endpoint. Not an STP v1.1 test case.
describe('GET /users', () => {
  it('returns the rows of the users table', async () => {
    const res = await request(createApp(dbUp(SAMPLE_USERS))).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(SAMPLE_USERS);
  });

  it('returns an empty array when the table is empty', async () => {
    const res = await request(createApp(dbUp([]))).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 500 when the query fails', async () => {
    const res = await request(createApp(dbDown())).get('/users');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });
});

// Checks unknown routes return 404. Not an STP v1.1 test case.
describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(createApp(dbUp())).get('/nope');

    expect(res.status).toBe(404);
  });
});
