import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbDown, dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { Service } from '../src/services.ts';

import { fakeServices } from './fake-services.ts';

const SAMPLE_USERS = [
  {
    id: 1,
    email: 'dev@example.com',
    username: 'Dev User',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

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

describe('GET /health/services', () => {
  it('returns 200 and status ok when every service is live and ready', async () => {
    const app = createApp(dbUp(), { services: SERVICES, fetch: fakeServices() });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      services: [
        { service: 'auth', live: true, ready: true, latencyMs: expect.any(Number), circuit: 'closed' },
        { service: 'cart', live: true, ready: true, latencyMs: expect.any(Number), circuit: 'closed' },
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
        { service: 'auth', live: true, ready: true, latencyMs: expect.any(Number), circuit: 'closed' },
        {
          service: 'cart',
          live: true,
          ready: false,
          latencyMs: expect.any(Number),
          error: '/ready: HTTP 503',
          circuit: 'closed',
        },
      ],
    });
  });

  it('returns 503 when a service is down entirely', async () => {
    const app = createApp(dbUp(), { services: SERVICES, fetch: fakeServices({ auth: 'down' }) });
    const res = await request(app).get('/health/services');

    expect(res.status).toBe(503);
    expect(res.body.services[0]).toMatchObject({ service: 'auth', live: false, error: '/health: ECONNREFUSED' });
  });

  it('checks every service at the same time, not one after another', async () => {
    const fetchFn = fakeServices({}, { delayMs: 20 });
    await request(createApp(dbUp(), { services: SERVICES, fetch: fetchFn })).get('/health/services');

    // 2 services x (/health + /ready), all in flight together.
    expect(fetchFn.maxInFlight()).toBe(4);
  });

  it('returns 200 and an empty list when no services are configured', async () => {
    const res = await request(createApp(dbUp())).get('/health/services');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', services: [] });
  });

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

describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(createApp(dbUp())).get('/nope');

    expect(res.status).toBe(404);
  });
});
